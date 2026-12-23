$(document).ready(function () {
  window.CONTENT.verifying_blurb = '';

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
    style.textContent = '#phoneVerificationControl_but_change_claims { display: none !important; }';
    document.head.appendChild(style);
  })();

  var resendTimerInterval = null;

  function startResendTimer() {
    if (resendTimerInterval) clearInterval(resendTimerInterval);

    var $btn = $('#phoneVerificationControl_but_send_new_code');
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

  $(document).on('click', '#phoneVerificationControl_but_send_code', async function () {
    await waitForElementVisible('.verificationCode_li');

    $('#api').show();
    const introMessage = window?.SA_FIELDS.AttributeFields[0]?.DISPLAY_CONTROL_CONTENT?.intro_msg;
    if (introMessage) {
      $('#api h1').text(introMessage);
    }

    $('.phone_li').addClass('none');
    $('.intro').addClass('none');
    startResendTimer();
  });

  $(document).on('click', '#phoneVerificationControl_but_send_new_code', function () {
    startResendTimer();
  });

  (function blockEmptyCodeVerify() {
    document.addEventListener('click', function (e) {
      var btn = document.getElementById('phoneVerificationControl_but_verify_code');
      if (e.target === btn || (btn && btn.contains(e.target))) {
        var codeInput = document.getElementById('verificationCode');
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

  function checkVerificationState() {
    var changeBtn = document.getElementById('phoneVerificationControl_but_change_claims');
    if (changeBtn && changeBtn.style.display !== 'none' && changeBtn.getAttribute('aria-hidden') !== 'true') {
      return 'success';
    }
    var errorEl = document.getElementById('phoneVerificationControl_error_message');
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

  // Bug 269314: set while a Continue submit is in flight so the page never posts twice. A second
  // post lands on a B2C transaction that has already moved on (the first one created the account)
  // and bounces the user to the login page with the signup only half finished.
  var continueInFlight = false;

  // Runs once the code is verified: hides the control and submits the page via #continue.
  // Shared by the Verify click and the Enter key so both go through exactly the same path.
  async function advanceAfterVerified() {
    if (continueInFlight) return;

    $('#phoneVerificationControl_success_message').hide();
    $('.phoneVerificationCode_li').addClass('none');
    $('#phoneVerificationControl').addClass('none');
    $('.phone_li').addClass('none');

    var continueBtn = document.getElementById('continue');
    if (!continueBtn) return;

    continueInFlight = true;
    await waitForButtonEnabled('continue');
    await new Promise(function (r) { setTimeout(r, 1000); });
    $('#cancel').hide();
    $('#attributeVerification > .buttons').css('display', 'flex');
    continueBtn.click();
    waitForElementVisible('#claimVerificationServerError').then(function () {
      continueInFlight = false;
      $('#attributeVerification > .buttons').css('display', 'none');
      var $err = $('#claimVerificationServerError');
      var errText = ($err.text() || '').toLowerCase();
      if (errText.indexOf('already exists') !== -1 || errText.indexOf('specified id') !== -1) {
        $err.text('An account already exists with this phone number.');
      }
      $('#api').show();
      $('#phoneVerificationControl').removeClass('none');
      $('.phoneVerificationCode_li').removeClass('none');
      $('.phone_li').removeClass('none');
    });
  }

  $(document).on('click', '#phoneVerificationControl_but_verify_code', async function () {
    var codeValue = $('#verificationCode').val();
    if (!codeValue || !codeValue.trim()) {
      return;
    }

    var result = await waitForVerificationResult();

    if (result === 'error') {
      $('#phoneVerificationControl').removeClass('none');
      $('.phoneVerificationCode_li').removeClass('none');
      return;
    }

    await advanceAfterVerified();
  });

  // Bug 269314: pressing Enter in the code box used to set off two things at once - B2C's own
  // Enter binding verified the code (without firing the click handler above), and the browser's
  // implicit form submission pressed the hidden #continue before verification had finished. The
  // early submit came back with "Verification is necessary. Please click Send button." next to
  // "The code has been verified", the auto-continue never ran, and the page was stuck (or, if the
  // two submits raced, the user landed on login with a half-created account).
  //
  // Take Enter over in the capture phase - before B2C's handlers or the browser's default action
  // run - and route it through the same buttons a mouse user would press.
  function isVisible(el) {
    return !!el && $(el).is(':visible') && el.getAttribute('aria-disabled') !== 'true' && !el.disabled;
  }

  function handleEnterKey(e) {
    if (e.key !== 'Enter' && e.keyCode !== 13) return;

    var form = document.getElementById('attributeVerification');
    if (!form || !form.contains(e.target)) return;

    // A focused button/link already turns Enter into its own click - leave those alone.
    var tag = (e.target.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'A' || tag === 'TEXTAREA') return;

    e.preventDefault();
    e.stopImmediatePropagation();

    // Only act on keydown; keypress/keyup are swallowed so nothing else reacts to the same press.
    if (e.type !== 'keydown' || e.repeat) return;

    if (checkVerificationState() === 'success') {
      advanceAfterVerified();
      return;
    }

    var verifyBtn = document.getElementById('phoneVerificationControl_but_verify_code');
    if (isVisible(verifyBtn)) {
      verifyBtn.click();
      return;
    }

    var sendBtn = document.getElementById('phoneVerificationControl_but_send_code');
    if (isVisible(sendBtn)) {
      sendBtn.click();
    }
  }

  document.addEventListener('keydown', handleEnterKey, true);
  document.addEventListener('keypress', handleEnterKey, true);
  document.addEventListener('keyup', handleEnterKey, true);

  // Resolves true once #phone has a value, false after a short timeout. On pages where the
  // phone is prefilled server-side (from the claim) this resolves immediately; on phone
  // sign-in the number is injected client-side (from sessionStorage) a moment after render,
  // so we wait for it before auto-sending — otherwise the one-shot check below would miss it.
  function waitForPhoneValue() {
    return new Promise((resolve) => {
      if ($('#phone').val().trim() !== '') {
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
        if ($('#phone').val().trim() !== '') done(true);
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

  waitForElementVisible('#phoneVerificationControl_but_send_code').then(async () => {
    const hasPhone = await waitForPhoneValue();
    if (hasPhone) {
      $('#phoneVerificationControl_but_send_code').click();
    }
  });
});