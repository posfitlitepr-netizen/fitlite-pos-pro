(function () {
  'use strict';

  // Hide broken fallback images without inline onerror=
  document.addEventListener('error', function (e) {
    var t = e && e.target;
    if (t && t.dataset && t.dataset.hideOnError === '1') {
      t.style.display = 'none';
    }
  }, true);

  // Touch feedback tiles without inline ontouchstart=/ontouchend=/ontouchcancel=
  document.addEventListener('touchstart', function (e) {
    var tile = e.target && e.target.closest && e.target.closest('[data-tap-tile="1"]');
    if (tile) tile.classList.add('step-tapped');
  }, { passive: true });
  document.addEventListener('touchend', function (e) {
    var tile = e.target && e.target.closest && e.target.closest('[data-tap-tile="1"]');
    if (tile) setTimeout(function () { tile.classList.remove('step-tapped'); }, 180);
  }, { passive: true });
  document.addEventListener('touchcancel', function (e) {
    var tile = e.target && e.target.closest && e.target.closest('[data-tap-tile="1"]');
    if (tile) tile.classList.remove('step-tapped');
  }, { passive: true });

  var CLICK_ACTIONS = {
    openAuthGate: function (el) {
      if (typeof openAuthGateFromWebsite === 'function') openAuthGateFromWebsite(el.dataset.flA || 'login');
    },
    switchSitePage: function (el) {
      if (typeof switchSitePage === 'function') switchSitePage(el.dataset.flA || 'home');
    },
    scrollSiteTop: function () {
      var w = document.getElementById('public-website');
      if (w) w.scrollTo({ top: 0, behavior: 'smooth' });
    },
    openCookieBanner: function () {
      document.getElementById('cookie-consent-banner')?.classList.remove('hidden');
    },
    openGateGrievance: function () {
      if (typeof window.openGateGrievanceModal === 'function') window.openGateGrievanceModal();
    },
    switchGateGrievanceTab: function (el) {
      if (typeof window.switchGateGrievanceTab === 'function') window.switchGateGrievanceTab(el.dataset.flA || 'track');
    },
    goSignupStepIfPast: function (el) {
      var stepNum = Number(el.dataset.flA || 1);
      if (typeof _gsStep === 'number' && stepNum < _gsStep && typeof goSignupStep === 'function') goSignupStep(stepNum);
    },
    hideEl: function (el) {
      var target = document.getElementById(el.dataset.flA || '');
      if (target) target.classList.add('hidden');
    },
    saPlansTab: function (el) {
      document.querySelector('.sap-tab-btn[data-sap-tab="' + (el.dataset.flA || '') + '"]')?.click();
    },
    saSupportTicketsTab: function () {
      if (typeof switchView === 'function') switchView('sa_support');
      document.querySelector('[data-saur-tab=tickets]')?.click();
    },
    switchView: function (el) {
      if (typeof switchView === 'function') switchView(el.dataset.flA || 'counter');
    },
    openSctMemberForm: function () {
      if (typeof openSctMemberForm === 'function') openSctMemberForm();
    },
    switchSctTab: function (el) {
      if (typeof switchSctTab === 'function') switchSctTab(el.dataset.flA || 'members');
    },
    jumpAndroidPos: function (el) {
      if (typeof window.jumpAndroidPosSection === 'function') window.jumpAndroidPosSection(el.dataset.flA || 'tables');
    },
    openStaffBlank: function () {
      window.open('/staff', '_blank');
    },
    smOpenAddStaff: function (el) {
      if (typeof smOpenAddStaff === 'function') smOpenAddStaff(el.dataset.flA || undefined);
    },
    smSwitchTab: function (el) {
      if (typeof smSwitchTab === 'function') smSwitchTab(el.dataset.flA || 'overview');
    },
    genSmMpin: function () {
      var inp = document.getElementById('sm-in-mpin');
      if (inp) inp.value = String(Math.floor(100000 + Math.random() * 900000));
    },
    smSaveStaffAccount: function () {
      if (typeof smSaveStaffAccount === 'function') smSaveStaffAccount();
    },
    smBulkMarkAttendance: function (el) {
      if (typeof smBulkMarkAttendance === 'function') smBulkMarkAttendance(el.dataset.flA || 'Present');
    },
    smAddShift: function () {
      if (typeof smAddShift === 'function') smAddShift();
    },
    smAddHoliday: function () {
      if (typeof smAddHoliday === 'function') smAddHoliday();
    },
    smGenerateBulkPayroll: function () {
      if (typeof smGenerateBulkPayroll === 'function') smGenerateBulkPayroll();
    },
    smAddAdvance: function () {
      if (typeof smAddAdvance === 'function') smAddAdvance();
    },
    smAddOvertime: function () {
      if (typeof smAddOvertime === 'function') smAddOvertime();
    },
    smApplyPermPreset: function (el) {
      if (typeof smApplyPermPreset === 'function') smApplyPermPreset(el.dataset.flA || 'Manager');
    },
    smExportExcel: function () {
      if (typeof smExportExcel === 'function') smExportExcel();
    },
    fitlitePrintStaffReport: function () {
      if (typeof fitlitePrintStaffReport === 'function') fitlitePrintStaffReport();
    },
    smSaveSettings: function () {
      if (typeof smSaveSettings === 'function') smSaveSettings();
    },
    switchStaffPortalTab: function (el) {
      if (typeof window.switchStaffPortalTab === 'function') window.switchStaffPortalTab(el.dataset.flA || 'duty');
    },
    handleStaffSelfPunch: function () {
      if (typeof window.handleStaffSelfPunch === 'function') window.handleStaffSelfPunch();
    },
    handleStaffSelfLeave: function () {
      if (typeof window.handleStaffSelfLeave === 'function') window.handleStaffSelfLeave();
    },
    setPlanTabPlans: function () {
      if (typeof window.setRestaurantPlanFlowTab === 'function') window.setRestaurantPlanFlowTab('plans');
    },
    clickById: function (el) {
      document.getElementById(el.dataset.flA || '')?.click();
    },
    editProfileUpi: function () {
      document.getElementById('btn-edit-profile')?.click();
      setTimeout(function () {
        var u = document.getElementById('prof-upi');
        if (u) { u.focus(); u.select(); }
      }, 60);
    },
    openQrScanner: function () {
      if (elCloseSheetIfNeeded()) {}
      if (typeof window.openDesktopQrScannerModal === 'function') window.openDesktopQrScannerModal();
    },
    openSheetQrScanner: function () {
      document.getElementById('android-more-sheet')?.classList.remove('is-open');
      if (typeof window.openDesktopQrScannerModal === 'function') window.openDesktopQrScannerModal();
    },
    openMenuSmartImport: function () {
      if (typeof window.openMenuSmartImportModal === 'function') window.openMenuSmartImportModal();
    },
    saRelSelectAll: function (el) {
      var val = el.dataset.flA === '1';
      document.querySelectorAll('.sa-rel-rest-chk').forEach(function (c) { c.checked = val; });
    },
    switchStaffMobileSection: function (el) {
      if (typeof window.switchStaffMobileSection === 'function') window.switchStaffMobileSection(el.dataset.flA || 'duty');
    },
    cfMenuTab: function () {
      document.querySelector('.cf-nav-tab[data-cf-tab="menu"]')?.click();
    },
    selectStaffIdx: function (el) {
      if (typeof state !== 'undefined') state.selectedStaffIdx = Number(el.dataset.flA || 0);
      if (typeof renderStaffView === 'function') renderStaffView();
    },
    smAdminAction: function (el) {
      if (typeof smAdminAction === 'function') smAdminAction(Number(el.dataset.flA || 0), el.dataset.flB || '');
    },
    smMarkAtt: function (el) {
      if (typeof smMarkAtt === 'function') smMarkAtt(Number(el.dataset.flA || 0), el.dataset.flB || 'Present');
    },
    smToggleMultiStaff: function (el) {
      if (typeof window.smToggleMultiStaff === 'function') window.smToggleMultiStaff(el.dataset.flA || '');
    },
    smToggleAllMultiStaff: function () {
      if (typeof window.smToggleAllMultiStaff === 'function') window.smToggleAllMultiStaff();
    },
    smToggleMultiDate: function (el) {
      if (typeof window.smToggleMultiDate === 'function') window.smToggleMultiDate(el.dataset.flA || '');
    },
    smShiftMultiCalMonth: function (el) {
      if (typeof window.smShiftMultiCalMonth === 'function') window.smShiftMultiCalMonth(Number(el.dataset.flA || 0));
    },
    smClearMultiDates: function () {
      if (typeof window.smClearMultiDates === 'function') window.smClearMultiDates();
    },
    smAddMultiDateRange: function () {
      if (typeof window.smAddMultiDateRange === 'function') window.smAddMultiDateRange();
    },
    smApplyMultiDateAttendance: function () {
      if (typeof window.smApplyMultiDateAttendance === 'function') window.smApplyMultiDateAttendance();
    },
    smDecideLeave: function (el) {
      if (typeof smDecideLeave === 'function') smDecideLeave(el.dataset.flA || '', el.dataset.flB || 'Approved');
    },
    smRecordSalaryPayment: function (el) {
      if (typeof smRecordSalaryPayment === 'function') smRecordSalaryPayment(el.dataset.flA || '', Number(el.dataset.flB || 0));
    },
    openRestProfile: function (el) {
      if (typeof window.openRestaurantProfileScreen === 'function') {
        var opts = el.dataset.flB === 'discount' ? { focusDiscount: true } : undefined;
        window.openRestaurantProfileScreen(el.dataset.flA || '', opts);
      }
    },
    openSaDeleteRest: function (el) {
      if (typeof window.openSaDeleteRestModal === 'function') window.openSaDeleteRestModal(el.dataset.flA || '');
    },
    inspectRestPos: function (el) {
      if (typeof window.inspectRestaurantPos === 'function') window.inspectRestaurantPos(el.dataset.flA || '');
    },
    sctMemberRow: function (el, ev) {
      if (ev.target && ev.target.closest && ev.target.closest('button')) return;
      if (typeof openSctMemberProfileModal === 'function') openSctMemberProfileModal(el.dataset.flA || '');
    },
    openSctMemberProfile: function (el) {
      if (typeof openSctMemberProfileModal === 'function') openSctMemberProfileModal(el.dataset.flA || '');
    },
    deleteSctMember: function (el) {
      if (typeof deleteSctMember === 'function') deleteSctMember(el.dataset.flA || '');
    },
    selectSctRole: function (el) {
      if (typeof state !== 'undefined' && state.saCompanyTeam) state.saCompanyTeam.selectedRole = el.dataset.flA || '';
      if (typeof renderSaCompanyTeamView === 'function') renderSaCompanyTeamView();
    },
    toggleSctTaskStatus: function (el) {
      if (typeof toggleSctTaskStatus === 'function') toggleSctTaskStatus(el.dataset.flA || '');
    },
    setSctMemberStatus: function (el) {
      if (typeof setSctMemberStatus === 'function') setSctMemberStatus(el.dataset.flA || '', el.dataset.flB || 'Active');
    },
    toggleSctPayout: function (el) {
      if (typeof toggleSctPayout === 'function') toggleSctPayout(el.dataset.flA || '');
    },
    openSahOrSwitchHelp: function (el) {
      if (typeof openSahTicketModal === 'function') openSahTicketModal(el.dataset.flA || '');
      else if (typeof switchView === 'function') switchView('sa_help');
    },
    saPromoteRelease: function (el) {
      if (typeof saPromoteReleaseToAll === 'function') saPromoteReleaseToAll(el.dataset.flA || '');
    },
    saRollbackVersion: function (el) {
      if (typeof saRollbackToVersion === 'function') saRollbackToVersion(el.dataset.flA || '');
    },
    saSwitchOutletVer: function (el) {
      if (typeof saSwitchOutletVersion === 'function') saSwitchOutletVersion(Number(el.dataset.flA || 0));
    },
    saActionPreviewDoc: function (el) {
      if (typeof saActionPreviewDoc === 'function') {
        saActionPreviewDoc(el.dataset.flA || '', el.dataset.flB || '', el.dataset.flC || '', el.dataset.flD || '');
      }
    },
    saActionDownloadDoc: function (el) {
      if (typeof saActionDownloadDoc === 'function') {
        saActionDownloadDoc(el.dataset.flA || '', el.dataset.flB || '', el.dataset.flC || '');
      }
    }
  };

  function elCloseSheetIfNeeded() { return false; }

  var CHANGE_ACTIONS = {
    renderStaffView: function () {
      if (typeof renderStaffView === 'function') renderStaffView();
    },
    selectStaffFromSelect: function (el) {
      if (typeof state !== 'undefined') state.selectedStaffIdx = Number(el.value || 0);
      if (typeof renderStaffView === 'function') renderStaffView();
    },
    toggleSaRelOutletsWrap: function (el) {
      document.getElementById('sa-rel-outlets-wrap')?.classList.toggle('hidden', el.value !== 'BETA_SELECTED');
    },
    smTogglePerm: function (el) {
      if (typeof smTogglePerm === 'function') smTogglePerm(Number(el.dataset.flA || 0), el.dataset.flB || '', Boolean(el.checked));
    },
    toggleSctRolePerm: function (el) {
      if (typeof state === 'undefined' || !state.saCompanyTeam?.roles) return;
      var r = state.saCompanyTeam.roles.find(function (x) { return x.name === el.dataset.flA; });
      var p = el.dataset.flB;
      if (!r || !p) return;
      if (el.checked) {
        if (r.perms.indexOf(p) < 0) r.perms.push(p);
      } else {
        r.perms = r.perms.filter(function (x) { return x !== p; });
      }
    }
  };

  var INPUT_ACTIONS = {
    renderStaffView: function () {
      if (typeof renderStaffView === 'function') renderStaffView();
    },
    renderSaVersionRolloutManager: function () {
      if (typeof renderSaVersionRolloutManager === 'function') renderSaVersionRolloutManager();
    }
  };

  document.addEventListener('click', function (ev) {
    var stopEl = ev.target && ev.target.closest && ev.target.closest('[data-fl-stop="1"]');
    if (stopEl) ev.stopPropagation();
    var prevEl = ev.target && ev.target.closest && ev.target.closest('[data-fl-prevent="1"]');
    if (prevEl) ev.preventDefault();
    var actEl = ev.target && ev.target.closest && ev.target.closest('[data-fl-click]');
    if (actEl) {
      var fn = CLICK_ACTIONS[actEl.dataset.flClick];
      if (fn) fn(actEl, ev);
    }
  });

  document.addEventListener('change', function (ev) {
    var actEl = ev.target && ev.target.closest && ev.target.closest('[data-fl-change]');
    if (actEl) {
      var fn = CHANGE_ACTIONS[actEl.dataset.flChange];
      if (fn) fn(actEl, ev);
    }
  });

  document.addEventListener('input', function (ev) {
    var actEl = ev.target && ev.target.closest && ev.target.closest('[data-fl-input]');
    if (actEl) {
      var fn = INPUT_ACTIONS[actEl.dataset.flInput];
      if (fn) fn(actEl, ev);
    }
  });
})();
