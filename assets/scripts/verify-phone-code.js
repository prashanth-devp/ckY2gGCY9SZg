$(document).ready(function () {
  // Phone sign-in renders the Azure-MFA control "phoneVerificationControl" (claims phone /
  // verificationCode); phone SIGN-UP renders "phoneVerificationControlCustomOtp" (claims
  // phoneNumberReadOnly / otpCode). B2C prefixes every element id with the control id, so the
  // old hardcoded "#phoneVerificationControl_..." selectors matched nothing on signup: no
  // auto-send, no Enter handling, no auto-continue after verify. Match either control.
  var CTRL = '#phoneVerificationControl, #phoneVerificationControlCustomOtp';
  function ctrlSel(suffix) {
    return '#phoneVerificationControl' + suffix + ', #phoneVerificationControlCustomOtp' + suffix;
  }
  function ctrlEl(suffix) {
    return document.querySelector(ctrlSel(suffix));
  }
  var CODE_INPUT = '#verificationCode, #otpCode';
  var CODE_LI = '.verificationCode_li, .otpCode_li';
  var PHONE_LI = '.phone_li, .phoneNumberReadOnly_li';
  function phoneValue() {
    return ($('#phone').val() || $('#phoneNumberReadOnly').val() || $('#phoneNumber').val() || '').trim();
  }

  if (window.CONTENT) window.CONTENT.verifying_blurb = '';

  (function preventApiHide() {
    var apiEl = document.getElementById('api');
    if (!apiEl) return;

    var observer = new MutationObserver(function () {
      if (apiEl.style.display === 'none') {
        apiEl.style.display = '';
      }
    });

    observer.observe(apiEl, { attributes: true, attributeFilter: ['style'] });
  })();

  // Bug 252397: B2C puts a "Change" button on the verified card. It only resets the claim, and the
  // phone row is hidden on every page that loads this script, so there is nothing left to change -
  // take it off the page.
  //
  // Hidden with a stylesheet rule rather than an inline style on purpose: checkVerificationState()
  // below reads this button's own style.display to tell a verified code from a failed one, so
  // setting display:none on the element would make success undetectable and stall the auto-advance.
  (function hideChangeClaims() {
    var style = document.createElement('style');
    style.textContent = ctrlSel('_but_change_claims') + ' { display: none !important; }';
    document.head.appendChild(style);
  })();

  var resendTimerInterval = null;

  function startResendTimer() {
    if (resendTimerInterval) clearInterval(resendTimerInterval);

    var $btn = $(ctrlSel('_but_send_new_code'));
    var label = $btn.text().replace(/\s*\(\d+s\)$/, '').trim() || 'Resend code';
    var remaining = 60;

    $btn.text(label + ' (' + remaining + 's)');
    $btn.css({ 'pointer-events': 'none', 'opacity': '0.6' });

    resendTimerInterval = setInterval(function () {
      remaining--;
      if (remaining <= 0) {
        clearInterval(resendTimerInterval);
        resendTimerInterval = null;
        $btn.text(label);
        $btn.css({ 'pointer-events': '', 'opacity': '' });
      } else {
        $btn.text(label + ' (' + remaining + 's)');
      }
    }, 1000);
  }

  function waitForElement(selector) {
    return new Promise((resolve) => {
      if (document.querySelector(selector)) {
        resolve();
        return;
      }

      const observer = new MutationObserver((mutations, obs) => {
        if (document.querySelector(selector)) {
          obs.disconnect();
          resolve();
        }
      });

      observer.observe(document.body, {
        childList: true,
        subtree: true,
      });
    });
  }

  function waitForElementVisible(selector) {
    return new Promise((resolve) => {
      if ($(selector).is(':visible')) {
        resolve();
        return;
      }

      const observer = new MutationObserver((mutations, obs) => {
        if ($(selector).is(':visible')) {
          obs.disconnect();
          resolve();
        }
      });

      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class'],
      });
    });
  }

  function waitForButtonEnabled(buttonId) {
    return new Promise((resolve) => {
      const button = document.getElementById(buttonId);

      if (button && button.getAttribute('aria-disabled') !== 'true' && !button.disabled) {
        resolve(button);
        return;
      }

      const observer = new MutationObserver((mutations, obs) => {
        const button = document.getElementById(buttonId);
        if (button && button.getAttribute('aria-disabled') !== 'true' && !button.disabled) {
          obs.disconnect();
          resolve(button);
        }
      });

      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-disabled', 'disabled'],
      });
    });
  }

  $(document).on('click', ctrlSel('_but_send_code'), async function () {
    await waitForElementVisible(CODE_LI);

    $('#api').show();
    const introMessage = window.SA_FIELDS?.AttributeFields?.[0]?.DISPLAY_CONTROL_CONTENT?.intro_msg;
    if (introMessage) {
      $('#api h1').text(introMessage);
    }

    $(PHONE_LI).addClass('none');
    $('.intro').addClass('none');
    startResendTimer();
  });

  $(document).on('click', ctrlSel('_but_send_new_code'), function () {
    startResendTimer();
  });

  (function blockEmptyCodeVerify() {
    document.addEventListener('click', function (e) {
      var btn = ctrlEl('_but_verify_code');
      if (e.target === btn || (btn && btn.contains(e.target))) {
        var codeInput = document.querySelector(CODE_INPUT);
        if (!codeInput || !codeInput.value.trim()) {
          e.stopImmediatePropagation();
          e.preventDefault();
          var errorEl = codeInput
            ? codeInput.closest('.attrEntry').querySelector('.error.itemLevel')
            : null;
          if (errorEl) {
            errorEl.textContent = 'This field is required';
            errorEl.classList.add('show');
            errorEl.setAttribute('aria-hidden', 'false');
          }
        }
      }
    }, true);
  })();

  // Pressing Enter in the code field would otherwise trigger the form's implicit submission
  // (the hidden/disabled #continue), so nothing visible happens. Route Enter to the Verify code
  // button instead - a real click, so it runs exactly the same path as clicking it: B2C's own
  // verify handler, blockEmptyCodeVerify above, and the auto-advance handler below.
  (function enterSubmitsVerifyCode() {
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.isComposing) return;
      var codeInput = document.querySelector(CODE_INPUT);
      if (!codeInput || e.target !== codeInput) return;

      var btn = ctrlEl('_but_verify_code');
      if (!btn || !$(btn).is(':visible') || btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
        return;
      }

      e.preventDefault();
      e.stopImmediatePropagation();
      btn.click();
    }, true);
  })();

  function checkVerificationState() {
    var changeBtn = ctrlEl('_but_change_claims');
    if (changeBtn && changeBtn.style.display !== 'none' && changeBtn.getAttribute('aria-hidden') !== 'true') {
      return 'success';
    }
    var errorEl = ctrlEl('_error_message');
    if (errorEl && errorEl.style.display !== 'none' && errorEl.textContent.trim()) {
      return 'error';
    }
    return null;
  }

  function waitForVerificationResult() {
    return new Promise(function (resolve) {
      var immediate = checkVerificationState();
      if (immediate) {
        resolve(immediate);
        return;
      }

      var pollInterval = setInterval(function () {
        var result = checkVerificationState();
        if (result) {
          clearInterval(pollInterval);
          if (observer) observer.disconnect();
          resolve(result);
        }
      }, 200);

      var observer = new MutationObserver(function () {
        var result = checkVerificationState();
        if (result) {
          clearInterval(pollInterval);
          observer.disconnect();
          resolve(result);
        }
      });

      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'aria-hidden'],
      });
    });
  }

  $(document).on('click', ctrlSel('_but_verify_code'), async function () {
    var codeValue = $(CODE_INPUT).val();
    if (!codeValue || !codeValue.trim()) {
      return;
    }

    var result = await waitForVerificationResult();

    if (result === 'error') {
      $(CTRL).removeClass('none');
      $('.phoneVerificationCode_li').removeClass('none');
      return;
    }

    continueAfterVerified();
  });

  // Advance once B2C reports the code verified, however verification was triggered. Previously
  // this only ran from the Verify-button click handler above, which could miss success: an error
  // left over from an earlier wrong code made waitForVerificationResult() resolve 'error'
  // immediately, so when the real success arrived nothing advanced and the page sat on
  // "The code has been verified" with B2C's Change button. Guarded so it runs once per success.
  var continueInProgress = false;

  new MutationObserver(function () {
    if (!continueInProgress && checkVerificationState() === 'success') {
      continueAfterVerified();
    }
  }).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'class', 'aria-hidden'],
  });

  async function continueAfterVerified() {
    if (continueInProgress) return;
    continueInProgress = true;

    $(ctrlSel('_success_message')).hide();
    $('.phoneVerificationCode_li').addClass('none');
    $(CTRL).addClass('none');
    $(PHONE_LI).addClass('none');

    var continueBtn = document.getElementById('continue');
    if (continueBtn) {
      await waitForButtonEnabled('continue');
      await new Promise(function (r) { setTimeout(r, 1000); });
      $('#cancel').hide();
      $('#attributeVerification > .buttons').css('display', 'flex');
      continueBtn.click();
      waitForElementVisible('#claimVerificationServerError').then(function () {
        $('#attributeVerification > .buttons').css('display', 'none');
        var $err = $('#claimVerificationServerError');
        var errText = ($err.text() || '').toLowerCase();
        if (errText.indexOf('already exists') !== -1 || errText.indexOf('specified id') !== -1) {
          $err.text('An account already exists with this phone number.');
        }
        $('#api').show();
        $(CTRL).removeClass('none');
        $('.phoneVerificationCode_li').removeClass('none');
        $(PHONE_LI).removeClass('none');
        continueInProgress = false;
      });
    }
  }

  // Resolves true once #phone has a value, false after a short timeout. On pages where the
  // phone is prefilled server-side (from the claim) this resolves immediately; on phone
  // sign-in the number is injected client-side (from sessionStorage) a moment after render,
  // so we wait for it before auto-sending — otherwise the one-shot check below would miss it.
  function waitForPhoneValue() {
    return new Promise((resolve) => {
      if (phoneValue() !== '') {
        resolve(true);
        return;
      }

      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        clearInterval(pollInterval);
        clearTimeout(timeout);
        observer.disconnect();
        resolve(value);
      };

      const check = () => {
        if (phoneValue() !== '') done(true);
      };

      const pollInterval = setInterval(check, 100);
      const timeout = setTimeout(() => done(false), 5000);
      const observer = new MutationObserver(check);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['value'],
      });
    });
  }

  // Record when B2C actually fires the phone control's SendCode request. A click on the Send
  // button only counts if this request goes out - B2C ignores the click if it lands before its
  // display-control handlers are bound, which leaves the page on the "Send verification code"
  // screen with no error.
  var sendCodeRequested = false;
  (function watchSendCodeRequests() {
    var XHR = window.XMLHttpRequest;
    if (!XHR || !XHR.prototype || XHR.prototype.opalPhoneSendCodeHooked) return;
    XHR.prototype.opalPhoneSendCodeHooked = true;
    var originalOpen = XHR.prototype.open;
    XHR.prototype.open = function (method, url) {
      var value = String(url || '');
      if (/DisplayControlAction/i.test(value) && /SendCode/i.test(value) && /phoneVerificationControl/i.test(value)) {
        sendCodeRequested = true;
      }
      return originalOpen.apply(this, arguments);
    };
  })();

  function sendStepStarted() {
    return (
      sendCodeRequested ||
      $(CODE_LI).is(':visible') ||
      checkVerificationState() === 'error'
    );
  }

  // Auto-send the code. When the phone is prefilled server-side (phone signup) this used to
  // click the instant the button appeared, which could land before B2C bound its handler, and
  // there was no retry. Give B2C a moment, then re-click until the SendCode request goes out.
  var AUTO_SEND_MAX_ATTEMPTS = 5;
  var AUTO_SEND_RETRY_MS = 1000;

  function autoSendCode(attempt) {
    if (sendStepStarted()) return;
    var $btn = $(ctrlSel('_but_send_code'));
    if (!$btn.length || attempt > AUTO_SEND_MAX_ATTEMPTS) return;
    $btn.click();
    setTimeout(function () {
      autoSendCode(attempt + 1);
    }, AUTO_SEND_RETRY_MS);
  }

  waitForElementVisible(ctrlSel('_but_send_code')).then(async () => {
    const hasPhone = await waitForPhoneValue();
    if (hasPhone) {
      setTimeout(function () {
        autoSendCode(1);
      }, 300);
    }
  });
});