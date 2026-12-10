/**
 * Generates the drop-in open-source browser SDK served at GET /sdk/aegispay.js.
 * Works on ANY website, static HTML page, React/Next.js/Vue app, WordPress site,
 * or mobile WebView with ZERO API keys and ZERO backend code required.
 *
 * Uses only safe DOM primitives (createElement/textContent) and enforces strict
 * postMessage origin verification against the serving gateway origin.
 */
export function buildEmbedSdkScript(gatewayOrigin: string): string {
  const safeOriginJson = JSON.stringify(gatewayOrigin.replace(/\/+$/, ''));

  return `/* AegisPay Open-Source Zero-Key Checkout SDK v2.0 (MIT License) */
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

  function isValidSessionId(id) {
    return typeof id === 'string' && /^cs_[a-zA-Z0-9_-]{8,48}$/.test(id);
  }

  function closeModal() {
    if (activeListener) {
      global.removeEventListener('message', activeListener);
      activeListener = null;
    }
    if (activeOverlay && activeOverlay.parentNode) {
      activeOverlay.parentNode.removeChild(activeOverlay);
    }
    activeOverlay = null;
  }

  /**
   * Zero-API-key session creation: calls POST /api/v1/public/checkout directly
   * from any browser or mobile WebView without requiring API keys or a backend.
   */
  function createPublicSession(options) {
    var opts = options || {};
    var amount = Number(opts.amount);
    if (!isFinite(amount) || amount < 1) {
      return Promise.reject(new Error('AegisPay.pay requires a valid positive amount.'));
    }

    var payload = {
      amount: amount,
      currency: opts.currency || 'INR',
      description: opts.description || 'Online Payment',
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

  function openCheckout(options) {
    var opts = options || {};
    var sessionId = opts.sessionId;
    if (!isValidSessionId(sessionId)) {
      throw new Error('AegisPay.openCheckout requires a valid sessionId (cs_...).');
    }

    closeModal();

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
      closeModal();
      if (typeof opts.onClose === 'function') opts.onClose();
    });

    topBar.appendChild(brandLabel);
    topBar.appendChild(closeBtn);

    var iframe = document.createElement('iframe');
    iframe.title = 'AegisPay Checkout';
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

    activeListener = function (event) {
      if (event.origin !== GATEWAY_ORIGIN) return;
      var msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.sessionId !== sessionId) return;

      if (msg.type === 'aegispay:confirmed') {
        if (typeof opts.onSuccess === 'function') opts.onSuccess(msg.receipt || msg);
      } else if (msg.type === 'aegispay:rejected') {
        if (typeof opts.onRejected === 'function') opts.onRejected(msg.receipt || msg);
      } else if (msg.type === 'aegispay:closed') {
        closeModal();
        if (typeof opts.onClose === 'function') opts.onClose();
      }
    };
    global.addEventListener('message', activeListener);

    return { close: closeModal, sessionId: sessionId };
  }

  /**
   * 1-line zero-API-key checkout launcher:
   * AegisPay.pay({ amount: 499, description: 'Pro Plan', onSuccess: (receipt) => {} })
   */
  function pay(options) {
    var opts = options || {};
    if (opts.sessionId && isValidSessionId(opts.sessionId)) {
      return Promise.resolve(openCheckout(opts));
    }
    return createPublicSession(opts).then(function (session) {
      var handle = openCheckout({
        sessionId: session.id,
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

  function getSessionStatus(sessionId) {
    if (!isValidSessionId(sessionId)) {
      return Promise.reject(new Error('Invalid sessionId'));
    }
    return fetch(GATEWAY_ORIGIN + '/api/v1/sessions/' + encodeURIComponent(sessionId))
      .then(function (res) {
        if (!res.ok) throw new Error('Unable to fetch session status');
        return res.json();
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
      } else if (opts.amount) {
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

      pay({
        amount: amount,
        currency: trigger.getAttribute('data-aegispay-currency') || 'INR',
        description: trigger.getAttribute('data-aegispay-description') || 'Online Payment',
        orderId: trigger.getAttribute('data-aegispay-order-id') || '',
        upiId: trigger.getAttribute('data-aegispay-upi') || '',
        merchantName: trigger.getAttribute('data-aegispay-merchant') || '',
        accentColor: trigger.getAttribute('data-aegispay-color') || '',
        returnUrl: trigger.getAttribute('data-aegispay-return-url') || '',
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
    version: '2.0.0',
    origin: GATEWAY_ORIGIN,
    pay: pay,
    createPublicSession: createPublicSession,
    openCheckout: openCheckout,
    closeCheckout: closeModal,
    getSessionStatus: getSessionStatus,
    renderPayButton: renderPayButton
  };
})(window);
`;
}
