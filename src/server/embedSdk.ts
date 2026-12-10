/**
 * Generates the drop-in open-source browser SDK served at GET /sdk/aegispay.js.
 * Works on ANY shopping website, static HTML page, React/Next.js/Vue/Angular app,
 * WordPress/Shopify/WooCommerce store, or mobile WebView with ZERO API keys
 * and ZERO backend code required.
 *
 * Enforces strict per-session isolation (no timer/listener/callback crossing),
 * real-time SSE + postMessage deduplication, and zero-key receipt verification.
 */
export function buildEmbedSdkScript(gatewayOrigin: string): string {
  const safeOriginJson = JSON.stringify(gatewayOrigin.replace(/\/+$/, ''));

  return `/* AegisPay Open-Source Zero-Key Checkout SDK v2.2 (MIT License) */
(function (global) {
  'use strict';

  var FALLBACK_ORIGIN = ${safeOriginJson};
  var GATEWAY_ORIGIN = (function () {
    try {
      var scriptEl = document.currentScript;
      if (scriptEl && scriptEl.src) {
        return new URL(scriptEl.src, global.location.href).origin;
      }
    } catch (_) {
      // Fall back to server-provided origin
    }
    return FALLBACK_ORIGIN;
  })();

  var activeOverlay = null;
  var activeListener = null;
  var activeWatcher = null;
  var activeAutoCloseTimer = null;
  var activeModalSessionId = '';

  function isValidSessionId(id) {
    return typeof id === 'string' && /^cs_[a-zA-Z0-9_-]{8,48}$/.test(id);
  }

  function closeModal(expectedSessionId) {
    if (expectedSessionId && activeModalSessionId && expectedSessionId !== activeModalSessionId) {
      return;
    }
    if (activeAutoCloseTimer) {
      global.clearTimeout(activeAutoCloseTimer);
      activeAutoCloseTimer = null;
    }
    if (activeWatcher && typeof activeWatcher.stop === 'function') {
      activeWatcher.stop();
      activeWatcher = null;
    }
    if (activeListener) {
      global.removeEventListener('message', activeListener);
      activeListener = null;
    }
    if (activeOverlay && activeOverlay.parentNode) {
      activeOverlay.parentNode.removeChild(activeOverlay);
    }
    activeOverlay = null;
    activeModalSessionId = '';
  }

  /**
   * Computes shopping cart totals and concise order summary when opts.items is provided.
   */
  function normalizeCartOptions(opts) {
    var amount = Number(opts.amount);
    var description = opts.description || '';

    if (Array.isArray(opts.items) && opts.items.length > 0) {
      var computedTotal = 0;
      var names = [];
      for (var i = 0; i < opts.items.length; i++) {
        var item = opts.items[i] || {};
        var unitPrice = Number(item.price || item.amount || 0);
        var qty = Math.max(1, Number(item.quantity || item.qty || 1));
        if (isFinite(unitPrice) && unitPrice > 0) {
          computedTotal += unitPrice * qty;
        }
        if (item.name) {
          names.push(qty > 1 ? String(item.name) + ' x' + qty : String(item.name));
        }
      }
      if (!isFinite(amount) || amount < 1) {
        amount = Math.round(computedTotal * 100) / 100;
      }
      if (!description && names.length > 0) {
        description =
          names.length === 1
            ? names[0]
            : names[0] + ' + ' + (names.length - 1) + ' more item(s)';
      }
    }

    return {
      amount: amount,
      description: description || 'Online Payment'
    };
  }

  /**
   * Zero-API-key session creation: calls POST /api/v1/public/checkout directly
   * from any browser, shopping site, or mobile WebView without requiring API keys or a backend.
   */
  function createPublicSession(options) {
    var opts = options || {};
    var normalized = normalizeCartOptions(opts);
    var amount = normalized.amount;
    if (!isFinite(amount) || amount < 1) {
      return Promise.reject(new Error('AegisPay.pay requires a valid positive amount or items array.'));
    }

    var payload = {
      amount: amount,
      currency: opts.currency || 'INR',
      description: normalized.description,
      orderId: opts.orderId || '',
      upiId: opts.upiId || opts.merchantVpa || '',
      merchantName: opts.merchantName || '',
      accentColor: opts.accentColor || '',
      payoutAccountName: opts.payoutAccountName || '',
      payoutBankName: opts.payoutBankName || '',
      payoutAccountNumber: opts.payoutAccountNumber || '',
      payoutIfscOrSwift: opts.payoutIfscOrSwift || '',
      customerName: opts.customerName || '',
      customerEmail: opts.customerEmail || '',
      returnUrl: opts.returnUrl || ''
    };

    return fetch(GATEWAY_ORIGIN + '/api/v1/public/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok || !data || !data.id) {
          throw new Error((data && data.error) || 'Could not start AegisPay checkout session.');
        }
        return data;
      });
    });
  }

  function getSessionStatus(sessionId) {
    if (!isValidSessionId(sessionId)) {
      return Promise.reject(new Error('Invalid sessionId'));
    }
    return fetch(GATEWAY_ORIGIN + '/api/v1/sessions/' + encodeURIComponent(sessionId), {
      cache: 'no-store'
    }).then(function (res) {
      if (!res.ok) throw new Error('Unable to fetch session status');
      return res.json();
    });
  }

  /**
   * Fetches the official server-verified payment receipt & gateway confirmation proof (zero API keys).
   */
  function getReceipt(sessionId) {
    if (!isValidSessionId(sessionId)) {
      return Promise.reject(new Error('Invalid sessionId'));
    }
    return fetch(GATEWAY_ORIGIN + '/api/v1/sessions/' + encodeURIComponent(sessionId) + '/receipt', {
      cache: 'no-store'
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || 'Receipt unavailable');
        return data;
      });
    });
  }

  /**
   * Verifies a receipt's gateway confirmation proof directly against the gateway (zero API keys).
   */
  function verifyReceipt(sessionId, confirmationProof) {
    if (!isValidSessionId(sessionId) || typeof confirmationProof !== 'string' || !confirmationProof) {
      return Promise.reject(new Error('sessionId and confirmationProof are required.'));
    }
    return fetch(GATEWAY_ORIGIN + '/api/v1/receipts/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sessionId, confirmationProof: confirmationProof })
    }).then(function (res) {
      return res.json();
    });
  }

  /**
   * Watches a single payment session in real time via SSE with automatic polling fallback.
   * Strictly scoped to sessionId with monotonic terminal state protection.
   */
  function watchSession(sessionId, callbacks) {
    if (!isValidSessionId(sessionId)) {
      throw new Error('AegisPay.watchSession requires a valid sessionId (cs_...).');
    }
    var cb = callbacks || {};
    var stopped = false;
    var lastStatus = '';
    var source = null;
    var timer = null;

    function stop() {
      stopped = true;
      if (source) {
        try { source.close(); } catch (_) {}
        source = null;
      }
      if (timer) {
        global.clearInterval(timer);
        timer = null;
      }
    }

    function handleUpdate(data) {
      if (stopped || !data || data.id !== sessionId || !data.status) return;
      if (data.status !== lastStatus) {
        lastStatus = data.status;
        if (typeof cb.onStatus === 'function') cb.onStatus(data);
        if (data.status === 'CONFIRMED') {
          stop();
          if (typeof cb.onSuccess === 'function') cb.onSuccess(data);
        } else if (data.status === 'REJECTED' || data.status === 'EXPIRED') {
          stop();
          if (typeof cb.onRejected === 'function') cb.onRejected(data);
        }
      }
    }

    if (typeof global.EventSource === 'function') {
      try {
        source = new global.EventSource(
          GATEWAY_ORIGIN + '/api/v1/sessions/' + encodeURIComponent(sessionId) + '/events'
        );
        source.addEventListener('session', function (event) {
          try {
            handleUpdate(JSON.parse(event.data));
          } catch (_) {}
        });
      } catch (_) {
        source = null;
      }
    }

    timer = global.setInterval(function () {
      if (stopped) return;
      getSessionStatus(sessionId).then(handleUpdate).catch(function () {});
    }, 2500);

    return { stop: stop };
  }

  function toReceiptPayload(raw) {
    var r = raw || {};
    return {
      sessionId: r.sessionId || r.id || '',
      receiptId: r.receiptId || '',
      confirmationId: r.confirmationId || '',
      orderId: r.orderId || '',
      amount: r.amount,
      currency: r.currency || 'INR',
      status: r.status || 'CONFIRMED',
      utr: r.utr || r.submittedUtr || '',
      verifiedBy: r.verifiedBy || '',
      verifiedAt: r.verifiedAt || '',
      gatewayConfirmed: Boolean(r.gatewayConfirmed || r.status === 'CONFIRMED'),
      confirmationProof: r.confirmationProof || ''
    };
  }

  function openCheckout(options) {
    var opts = options || {};
    var sessionId = opts.sessionId;
    if (!isValidSessionId(sessionId)) {
      throw new Error('AegisPay.openCheckout requires a valid sessionId (cs_...).');
    }

    // Tear down any previous modal, listener, watcher, or pending autoClose timer first
    closeModal();
    activeModalSessionId = sessionId;

    var overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'AegisPay Secure Checkout');
    overlay.style.position = 'fixed';
    overlay.style.inset = '0';
    overlay.style.zIndex = '2147483646';
    overlay.style.backgroundColor = 'rgba(15, 23, 42, 0.55)';
    overlay.style.display = 'flex';
    overlay.style.alignItems = 'center';
    overlay.style.justifyContent = 'center';
    overlay.style.padding = '16px';

    var container = document.createElement('div');
    container.style.position = 'relative';
    container.style.display = 'flex';
    container.style.flexDirection = 'column';
    container.style.width = '100%';
    container.style.maxWidth = '540px';
    container.style.height = 'min(740px, 92vh)';
    container.style.backgroundColor = '#ffffff';
    container.style.borderRadius = '14px';
    container.style.overflow = 'hidden';
    container.style.boxShadow = '0 24px 64px rgba(15, 23, 42, 0.28)';

    var topBar = document.createElement('div');
    topBar.style.display = 'flex';
    topBar.style.alignItems = 'center';
    topBar.style.justifyContent = 'space-between';
    topBar.style.padding = '10px 14px';
    topBar.style.backgroundColor = '#f8fafc';
    topBar.style.borderBottom = '1px solid #e2e8f0';
    topBar.style.flexShrink = '0';

    var brandLabel = document.createElement('span');
    brandLabel.textContent = 'AegisPay Secure Checkout';
    brandLabel.style.fontSize = '12px';
    brandLabel.style.fontWeight = '600';
    brandLabel.style.color = '#334155';
    brandLabel.style.fontFamily = 'system-ui, -apple-system, sans-serif';

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close checkout window');
    closeBtn.textContent = 'Close';
    closeBtn.style.padding = '4px 10px';
    closeBtn.style.fontSize = '12px';
    closeBtn.style.fontWeight = '600';
    closeBtn.style.color = '#0f172a';
    closeBtn.style.backgroundColor = '#ffffff';
    closeBtn.style.border = '1px solid #cbd5e1';
    closeBtn.style.borderRadius = '6px';
    closeBtn.style.cursor = 'pointer';
    closeBtn.addEventListener('click', function () {
      closeModal(sessionId);
      if (typeof opts.onClose === 'function') opts.onClose();
    });

    topBar.appendChild(brandLabel);
    topBar.appendChild(closeBtn);

    var iframe = document.createElement('iframe');
    iframe.title = 'AegisPay Secure Checkout';
    iframe.src = GATEWAY_ORIGIN + '/?session=' + encodeURIComponent(sessionId) + '&embed=1';
    iframe.style.width = '100%';
    iframe.style.flex = '1';
    iframe.style.border = '0';
    iframe.setAttribute('allow', 'clipboard-write');

    container.appendChild(topBar);
    container.appendChild(iframe);
    overlay.appendChild(container);
    document.body.appendChild(overlay);
    activeOverlay = overlay;

    // Strictly deliver terminal callbacks ONCE per sessionId (prevents duplicate or crossed callbacks)
    var terminalDelivered = false;
    function deliverTerminal(kind, rawReceipt) {
      if (terminalDelivered || activeModalSessionId !== sessionId) return;
      terminalDelivered = true;
      if (activeWatcher && typeof activeWatcher.stop === 'function') {
        activeWatcher.stop();
        activeWatcher = null;
      }
      var receipt = toReceiptPayload(rawReceipt);
      if (kind === 'confirmed') {
        if (typeof opts.onSuccess === 'function') opts.onSuccess(receipt);
        if (opts.autoClose) {
          var delay = typeof opts.autoCloseDelayMs === 'number' ? opts.autoCloseDelayMs : 2200;
          activeAutoCloseTimer = global.setTimeout(function () {
            closeModal(sessionId);
          }, Math.max(400, delay));
        }
      } else if (kind === 'rejected') {
        if (typeof opts.onRejected === 'function') opts.onRejected(receipt);
      }
    }

    activeListener = function (event) {
      if (event.origin !== GATEWAY_ORIGIN) return;
      var msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.sessionId !== sessionId) return;

      if (msg.type === 'aegispay:confirmed') {
        deliverTerminal('confirmed', msg.receipt || msg);
      } else if (msg.type === 'aegispay:rejected') {
        deliverTerminal('rejected', msg.receipt || msg);
      } else if (msg.type === 'aegispay:open_upi' && typeof msg.href === 'string') {
        var upiHref = msg.href.trim();
        var safeUpiPattern = /^(?:upi:\/\/pay\?|tez:\/\/upi\/pay\?|gpay:\/\/upi\/pay\?|phonepe:\/\/pay\?|paytmmp:\/\/pay\?|intent:\/\/(?:upi\/)?pay\?[^"'<>\s]+#Intent;scheme=(?:upi|tez|phonepe|paytmmp);(?:action=android\.intent\.action\.VIEW;)?(?:package=(?:com\.google\.android\.apps\.nbu\.paisa\.user|com\.phonepe\.app|net\.one97\.paytm|in\.org\.npci\.upiapp);)?(?:S\.browser_fallback_url=https?%3A%2F%2F[^"'<>\s;]+;)?end$)/i;
        if (upiHref.length <= 1536 && safeUpiPattern.test(upiHref)) {
          try {
            var anchor = document.createElement('a');
            anchor.href = upiHref;
            anchor.rel = 'noopener noreferrer';
            anchor.style.display = 'none';
            document.body.appendChild(anchor);
            anchor.click();
            document.body.removeChild(anchor);
          } catch (_) {
            // Fallback handled inside checkout iframe
          }
        }
      } else if (msg.type === 'aegispay:closed') {
        closeModal(sessionId);
        if (typeof opts.onClose === 'function') opts.onClose();
      }
    };
    global.addEventListener('message', activeListener);

    // Parallel SSE backup watcher so onSuccess still fires reliably even if cross-origin postMessage is delayed
    activeWatcher = watchSession(sessionId, {
      onSuccess: function (sessionData) {
        deliverTerminal('confirmed', sessionData);
      },
      onRejected: function (sessionData) {
        deliverTerminal('rejected', sessionData);
      }
    });

    return {
      close: function () {
        closeModal(sessionId);
      },
      sessionId: sessionId
    };
  }

  /**
   * 1-line zero-API-key checkout launcher (supports single items & shopping carts):
   * AegisPay.pay({ amount: 499, description: 'Pro Plan', onSuccess: (receipt) => {} })
   * AegisPay.pay({ items: [{ name: 'Sneakers', price: 1499, quantity: 1 }], onSuccess: (receipt) => {} })
   */
  function pay(options) {
    var opts = options || {};
    if (opts.sessionId && isValidSessionId(opts.sessionId)) {
      return Promise.resolve(openCheckout(opts));
    }
    return createPublicSession(opts).then(function (session) {
      var handle = openCheckout({
        sessionId: session.id,
        autoClose: Boolean(opts.autoClose),
        autoCloseDelayMs: opts.autoCloseDelayMs,
        onSuccess: opts.onSuccess,
        onRejected: opts.onRejected,
        onClose: opts.onClose
      });
      if (typeof opts.onSessionCreated === 'function') {
        opts.onSessionCreated(session);
      }
      return { session: session, close: handle.close };
    }).catch(function (err) {
      if (typeof opts.onError === 'function') {
        opts.onError(err);
      }
      throw err;
    });
  }

  function renderPayButton(target, options) {
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) throw new Error('AegisPay.renderPayButton target element not found.');
    var opts = options || {};

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = opts.label || 'Pay with AegisPay';
    btn.style.display = 'inline-flex';
    btn.style.alignItems = 'center';
    btn.style.justifyContent = 'center';
    btn.style.padding = '10px 18px';
    btn.style.fontSize = '14px';
    btn.style.fontWeight = '600';
    btn.style.color = '#ffffff';
    btn.style.backgroundColor = opts.accentColor || '#1D4ED8';
    btn.style.border = 'none';
    btn.style.borderRadius = '8px';
    btn.style.cursor = 'pointer';

    btn.addEventListener('click', function () {
      if (typeof opts.getSessionId === 'function') {
        btn.disabled = true;
        Promise.resolve(opts.getSessionId())
          .then(function (sid) {
            openCheckout({
              sessionId: sid,
              autoClose: Boolean(opts.autoClose),
              onSuccess: opts.onSuccess,
              onRejected: opts.onRejected,
              onClose: opts.onClose
            });
          })
          .finally(function () {
            btn.disabled = false;
          });
      } else if (opts.sessionId) {
        openCheckout(opts);
      } else if (opts.amount || (Array.isArray(opts.items) && opts.items.length > 0)) {
        btn.disabled = true;
        pay(opts)
          .catch(function () {
            // Surface via opts.onError if provided
          })
          .finally(function () {
            btn.disabled = false;
          });
      }
    });

    el.appendChild(btn);
    return btn;
  }

  // Zero-JavaScript declarative HTML button support:
  // Any <button data-aegispay-amount="499" data-aegispay-description="Pro Plan"> works automatically!
  function bindDeclarativeButtons() {
    if (global.__aegispayDeclarativeBound) return;
    global.__aegispayDeclarativeBound = true;

    document.addEventListener('click', function (event) {
      var target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      var trigger = target.closest('[data-aegispay-amount]');
      if (!trigger) return;

      var rawAmount = trigger.getAttribute('data-aegispay-amount');
      var amount = Number(rawAmount);
      if (!isFinite(amount) || amount < 1) return;

      event.preventDefault();
      if (trigger.getAttribute('data-aegispay-loading') === '1') return;
      trigger.setAttribute('data-aegispay-loading', '1');

      var autoCloseAttr = String(trigger.getAttribute('data-aegispay-auto-close') || '').toLowerCase();

      pay({
        amount: amount,
        currency: trigger.getAttribute('data-aegispay-currency') || 'INR',
        description: trigger.getAttribute('data-aegispay-description') || 'Online Payment',
        orderId: trigger.getAttribute('data-aegispay-order-id') || '',
        upiId: trigger.getAttribute('data-aegispay-upi') || '',
        merchantName: trigger.getAttribute('data-aegispay-merchant') || '',
        accentColor: trigger.getAttribute('data-aegispay-color') || '',
        customerName: trigger.getAttribute('data-aegispay-customer-name') || '',
        customerEmail: trigger.getAttribute('data-aegispay-customer-email') || '',
        returnUrl: trigger.getAttribute('data-aegispay-return-url') || '',
        autoClose: autoCloseAttr === '1' || autoCloseAttr === 'true',
        onSuccess: function (receipt) {
          trigger.dispatchEvent(new CustomEvent('aegispay:success', { bubbles: true, detail: receipt }));
        },
        onRejected: function (receipt) {
          trigger.dispatchEvent(new CustomEvent('aegispay:rejected', { bubbles: true, detail: receipt }));
        },
        onClose: function () {
          trigger.dispatchEvent(new CustomEvent('aegispay:close', { bubbles: true }));
        }
      })
        .catch(function (err) {
          trigger.dispatchEvent(new CustomEvent('aegispay:error', { bubbles: true, detail: err }));
        })
        .finally(function () {
          trigger.removeAttribute('data-aegispay-loading');
        });
    });
  }

  bindDeclarativeButtons();

  global.AegisPay = {
    version: '2.2.0',
    origin: GATEWAY_ORIGIN,
    pay: pay,
    createPublicSession: createPublicSession,
    openCheckout: openCheckout,
    closeCheckout: closeModal,
    getSessionStatus: getSessionStatus,
    getReceipt: getReceipt,
    verifyReceipt: verifyReceipt,
    watchSession: watchSession,
    renderPayButton: renderPayButton
  };
})(window);
`;
}
