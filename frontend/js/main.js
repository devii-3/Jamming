window.addEventListener("DOMContentLoaded", () => {
  let initialAuthUserId = "";
  try {
    const rawSaved = localStorage.getItem("jamming_user");
    if (rawSaved) initialAuthUserId = JSON.parse(rawSaved)?.userId || "";
  } catch (_) {}

  const socket = io(window.location.origin, {
    transports: ["websocket", "polling"],
    withCredentials: true,
    auth: initialAuthUserId ? { userId: initialAuthUserId } : undefined,
  });

  let currentUser = null;
  let activeRoomCode = null;
  let activeSocialView = false;
  let activeDmFriendId = null;

  // =========================================================================
  // VIEW STATE PERSISTENCE (sessionStorage across all viewport sizes)
  // =========================================================================
  const VIEW_STATE_KEY = "jamming_last_view_state";
  let isRestoringViewState = true;
  let restoredRoomSnapshot = null;
  let lastRestoredWatchQueueOpen = false;
  let viewStateProvider = null;

  function readSavedViewState() {
    try {
      const raw = sessionStorage.getItem(VIEW_STATE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function saveViewState(overrides = {}) {
    if (isRestoringViewState) return;
    try {
      const curPath = normalizeRoutePath(window.location.pathname) || "/";
      const hubSnap = typeof viewStateProvider === "function" ? viewStateProvider() || {} : {};
      const next = {
        path: curPath,
        activeSettingsTab: typeof activeSettingsTab === "string" ? activeSettingsTab : "account",
        settingsDetailOpen: Boolean(settingsModalShell?.classList.contains("is-detail-open")),
        roomCode: activeRoomCode || null,
        roomMode: activeRoomCode ? hubSnap.roomMode || "hub" : null,
        hubOpenPanels: activeRoomCode
          ? {
              studyOpen: Boolean(hubSnap.studyOpen),
              studyTab: hubSnap.studyTab || "timer",
              studyView: hubSnap.studyView || "hub",
              studySubjectId: hubSnap.studySubjectId || null,
              leftDrawer: hubSnap.leftDrawer || null,
              reportsMode: hubSnap.reportsMode || "day",
              chatOpen: Boolean(hubSnap.chatOpen),
              lastFocusedPanel: hubSnap.lastFocusedPanel || null,
              centerTasksHidden: Boolean(hubSnap.centerTasksHidden),
            }
          : null,
        watchQueueOpen: activeRoomCode ? Boolean(isRoomQueueOpen) : false,
        ...overrides,
        updatedAt: Date.now(),
      };
      sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify(next));
    } catch (_) {}
  }

  function clearSavedRoomState() {
    try {
      const existing = readSavedViewState();
      if (!existing) return;
      const next = {
        ...existing,
        path: existing.path && existing.path.startsWith("/room/") ? "/" : existing.path || "/",
        roomCode: null,
        roomMode: null,
        hubOpenPanels: null,
        watchQueueOpen: false,
        updatedAt: Date.now(),
      };
      sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify(next));
    } catch (_) {}
  }

  function clearAllSavedViewState() {
    try {
      sessionStorage.removeItem(VIEW_STATE_KEY);
    } catch (_) {}
  }

  window.addEventListener("beforeunload", () => saveViewState());
  window.addEventListener("pagehide", () => saveViewState());
  let roomSocialFriendId = null;
  let roomSocialFriend = null;
  let roomSocialMessages = [];
  let roomSocialLoadSeq = 0;
  const roomSocialRenderedIds = new Set();
  let routeNavSeq = 0;
  let pendingPostAuthRoute = null;
  let openedSettingsFromSpotifyCallback = false;
  let typingTimeout = null;
  let selectedAvatar = "https://api.dicebear.com/9.x/thumbs/svg?seed=Moon";
  let replyingTo = null;

  // Player state
  let activePlatform = null;
  let activeMediaType = null;
  let activePlayer = null;
  let currentMediaUrl = "";
  let activeObjectUrl = null;
  let currentLocalFileName = "";
  let partnerLocalFile = null;
  let pickingForPartnerPrompt = false;
  let ytPlayerReady = false;
  let vimeoPlayerReady = false;
  let scPlayerReady = false;
  let htmlVideoReady = false;
  let playerPollTimer = null;
  let isRemoteSync = false;
  let remoteSyncTimer = null;
  let mediaLoadSeq = 0;
  let pendingSyncState = null;
  let pendingRemoteEcho = null;
  let shouldStayPausedUntil = 0;
  let wantRemotePlaying = false;
  let autoplayFallbackTimer = null;
  let autoplayUnmuteBound = false;
  let wasMutedForAutoplay = false;
  let isDraggingTimeline = false;
  let lastKnownDuration = 0;
  let lastPolledYouTubeTime = null;
  let lastKnownScPosSec = null;
  let extensionExternalTabOpen = false;
  let extensionDetected = false;
  let extBridgeHookReady = false;
  let lastKnownExtTime = NaN;
  let pendingOpenTabTimer = null;
  let extRemoteSyncSuppressUntil = 0;
  const renderedMessageIds = new Set();
  const renderedRoomMessages = new Map();
  let roomMsgClientSeq = 0;

  // =========================================================================
  // REUSABLE FROSTED-GLASS LOADING OVERLAY CONTROLLER
  // =========================================================================
  const loaderOverlayEl = document.getElementById("cliko-loader-overlay");
  const loaderArcEl = document.getElementById("cliko-loader-arc");
  const loaderPercentEl = document.getElementById("cliko-loader-percent");
  const loaderCaptionEl = document.getElementById("cliko-loader-caption");

  const LOADER_RING_RADIUS = 54;
  const LOADER_RING_CIRCUMFERENCE = 2 * Math.PI * LOADER_RING_RADIUS;
  const LOADER_SHOW_DELAY_MS = 150;
  const LOADER_TICK_MS = 80;
  const LOADER_MAX_PENDING = 88;
  const LOADER_COMPLETE_HOLD_MS = 160;
  const LOADER_FADE_MS = 220;

  let loaderActiveCount = 0;
  let loaderIsVisible = false;
  let loaderProgress = 0;
  let loaderShowDelayTimer = null;
  let loaderProgressTimer = null;
  let loaderCompleteTimer = null;
  let loaderFadeTimer = null;

  function renderAppLoaderProgress(value) {
    const clamped = Math.max(0, Math.min(100, Number(value) || 0));
    loaderProgress = clamped;
    const rounded = Math.round(clamped);
    if (loaderPercentEl) {
      loaderPercentEl.textContent = `${rounded}%`;
    }
    if (loaderArcEl) {
      const offset = LOADER_RING_CIRCUMFERENCE * (1 - clamped / 100);
      loaderArcEl.style.strokeDasharray = `${LOADER_RING_CIRCUMFERENCE.toFixed(3)}`;
      loaderArcEl.style.strokeDashoffset = `${offset.toFixed(3)}`;
    }
  }

  function clearLoaderHideTimers() {
    if (loaderCompleteTimer) {
      clearTimeout(loaderCompleteTimer);
      loaderCompleteTimer = null;
    }
    if (loaderFadeTimer) {
      clearTimeout(loaderFadeTimer);
      loaderFadeTimer = null;
    }
  }

  function startLoaderProgressTicker() {
    if (loaderProgressTimer) clearInterval(loaderProgressTimer);
    loaderProgressTimer = setInterval(() => {
      if (loaderActiveCount <= 0 || !loaderIsVisible) {
        clearInterval(loaderProgressTimer);
        loaderProgressTimer = null;
        return;
      }
      if (loaderProgress >= LOADER_MAX_PENDING) {
        renderAppLoaderProgress(LOADER_MAX_PENDING);
        return;
      }
      const remaining = LOADER_MAX_PENDING - loaderProgress;
      const step = Math.max(0.35, remaining * 0.12);
      renderAppLoaderProgress(Math.min(LOADER_MAX_PENDING, loaderProgress + step));
    }, LOADER_TICK_MS);
  }

  function revealAppLoaderNow() {
    if (!loaderOverlayEl || loaderActiveCount <= 0) return;
    clearLoaderHideTimers();
    loaderIsVisible = true;
    renderAppLoaderProgress(0);
    loaderOverlayEl.hidden = false;
    loaderOverlayEl.setAttribute("aria-hidden", "false");
    // Force layout flush so opacity transition runs cleanly after removing [hidden]
    void loaderOverlayEl.offsetWidth;
    loaderOverlayEl.classList.add("is-visible");
    startLoaderProgressTicker();
  }

  function showAppLoader(caption = "WORKING ON IT...") {
    loaderActiveCount += 1;
    const label = String(caption || "WORKING ON IT...").trim() || "WORKING ON IT...";
    if (loaderCaptionEl) {
      loaderCaptionEl.textContent = label.toUpperCase();
    }

    clearLoaderHideTimers();

    if (loaderIsVisible && loaderOverlayEl) {
      loaderOverlayEl.hidden = false;
      loaderOverlayEl.setAttribute("aria-hidden", "false");
      loaderOverlayEl.classList.add("is-visible");
      if (loaderProgress >= 99) {
        renderAppLoaderProgress(12);
      }
      if (!loaderProgressTimer) {
        startLoaderProgressTicker();
      }
      return;
    }

    if (!loaderShowDelayTimer) {
      loaderShowDelayTimer = setTimeout(() => {
        loaderShowDelayTimer = null;
        if (loaderActiveCount > 0) {
          revealAppLoaderNow();
        }
      }, LOADER_SHOW_DELAY_MS);
    }
  }

  function hideAppLoader() {
    loaderActiveCount = Math.max(0, loaderActiveCount - 1);
    if (loaderActiveCount > 0) return;

    if (loaderShowDelayTimer) {
      clearTimeout(loaderShowDelayTimer);
      loaderShowDelayTimer = null;
    }
    if (loaderProgressTimer) {
      clearInterval(loaderProgressTimer);
      loaderProgressTimer = null;
    }

    if (!loaderIsVisible || !loaderOverlayEl) {
      return;
    }

    clearLoaderHideTimers();
    renderAppLoaderProgress(100);

    loaderCompleteTimer = setTimeout(() => {
      loaderCompleteTimer = null;
      if (loaderActiveCount > 0 || !loaderOverlayEl) return;

      loaderOverlayEl.classList.remove("is-visible");
      const fadeDuration = document.body.classList.contains("reduced-motion") ? 0 : LOADER_FADE_MS;

      loaderFadeTimer = setTimeout(() => {
        loaderFadeTimer = null;
        if (loaderActiveCount > 0 || !loaderOverlayEl) return;
        loaderOverlayEl.hidden = true;
        loaderOverlayEl.setAttribute("aria-hidden", "true");
        loaderIsVisible = false;
        renderAppLoaderProgress(0);
      }, fadeDuration);
    }, LOADER_COMPLETE_HOLD_MS);
  }

  async function withAppLoader(caption, asyncFn) {
    showAppLoader(caption);
    try {
      return await asyncFn();
    } finally {
      hideAppLoader();
    }
  }

  window.JammingLoader = { showAppLoader, hideAppLoader, withAppLoader };

  function suppressRemoteSync(ms = 1500) {
    isRemoteSync = true;
    clearTimeout(remoteSyncTimer);
    remoteSyncTimer = setTimeout(() => {
      isRemoteSync = false;
    }, ms);
  }

  function recordRemoteExpectation(action, currentTime) {
    if (!pendingRemoteEcho || performance.now() > pendingRemoteEcho.expiresAt) {
      pendingRemoteEcho = {
        actions: new Set(),
        targetTime: undefined,
        expiresAt: performance.now() + 5000,
      };
    }
    pendingRemoteEcho.actions.add(action);
    if (typeof currentTime === "number" && Number.isFinite(currentTime)) {
      pendingRemoteEcho.targetTime = currentTime;
    }
    pendingRemoteEcho.expiresAt = performance.now() + 5000;
  }

  function consumeRemoteExpectation(action, currentTime) {
    if (!pendingRemoteEcho) return false;
    if (performance.now() > pendingRemoteEcho.expiresAt) {
      pendingRemoteEcho = null;
      return false;
    }
    if (!pendingRemoteEcho.actions.has(action)) {
      pendingRemoteEcho = null;
      return false;
    }
    if (
      action === "seek" &&
      typeof currentTime === "number" &&
      typeof pendingRemoteEcho.targetTime === "number" &&
      Math.abs(currentTime - pendingRemoteEcho.targetTime) > 3
    ) {
      return false;
    }
    pendingRemoteEcho.actions.delete(action);
    if (pendingRemoteEcho.actions.size === 0) {
      pendingRemoteEcho = null;
    }
    return true;
  }

  function clearRemoteSyncLocks() {
    isRemoteSync = false;
    clearTimeout(remoteSyncTimer);
    pendingRemoteEcho = null;
    shouldStayPausedUntil = 0;
    wantRemotePlaying = false;
    clearTimeout(autoplayFallbackTimer);
    extRemoteSyncSuppressUntil = 0;
  }

  // --- DOM ELEMENTS: AUTH ---
  const loginSection = document.getElementById("login-section");
  const authTabs = document.querySelectorAll(".auth-tab");
  const authForms = {
    login: document.getElementById("login-form"),
    register: document.getElementById("register-form"),
  };
  const authErrorMsg = document.getElementById("auth-error-msg");
  const authSuccessMsg = document.getElementById("auth-success-msg");
  const openForgotBtn = document.getElementById("open-forgot-btn");
  const forgotForm = document.getElementById("forgot-form");
  const forgotIdentifierInput = document.getElementById("forgot-identifier");
  const forgotStep2 = document.getElementById("forgot-step-2");
  const forgotCodeInput = document.getElementById("forgot-code");
  const forgotNewPasswordInput = document.getElementById("forgot-new-password");
  const forgotSubmitBtn = document.getElementById("forgot-submit-btn");
  const backToLoginBtn = document.getElementById("back-to-login-btn");
  let forgotStep = 1;

  // --- DOM ELEMENTS: LOBBY & MODALS ---
  const section1 = document.getElementById("section-1");
  const section2 = document.getElementById("section-2");
  const sectionSocial = document.getElementById("section-social");
  const mobileBottomNav = document.getElementById("mobile-bottom-nav");
  const mobileNavHomeBtn = document.getElementById("mobile-nav-home");
  const mobileNavSocialBtn = document.getElementById("mobile-nav-social");
  const mobNavSettingsBtn = document.getElementById("mob-nav-settings");
  const mobileNavProfileBtn = document.getElementById("mobile-nav-profile");
  const settingsHelpBtn = document.getElementById("settings-help-btn");
  const homeLogoBtn = document.getElementById("home-logo-btn");
  const createRoomBtn = document.getElementById("create-room-btn");
  const openJoinModalBtn = document.getElementById("open-join-modal-btn");
  const leaveRoomBtn = document.getElementById("leave-room-btn");
  const roomSocialPopup = document.getElementById("room-social-popup");
  const roomSocialListView = document.getElementById("room-social-list-view");
  const roomSocialChatView = document.getElementById("room-social-chat-view");
  const roomSocialExpandBtn = document.getElementById("room-social-expand-btn");
  const roomSocialCloseBtn = document.getElementById("room-social-close-btn");
  const roomSocialConvList = document.getElementById("room-social-conv-list");
  const roomSocialBackBtn = document.getElementById("room-social-back-btn");
  const roomSocialChatAvatarWrap = document.getElementById("room-social-chat-avatar-wrap");
  const roomSocialChatName = document.getElementById("room-social-chat-name");
  const roomSocialChatExpandBtn = document.getElementById("room-social-chat-expand-btn");
  const roomSocialChatCloseBtn = document.getElementById("room-social-chat-close-btn");
  const roomSocialMessagesEl = document.getElementById("room-social-messages");
  const roomSocialComposerForm = document.getElementById("room-social-composer-form");
  const roomSocialMessageInput = document.getElementById("room-social-message-input");

  const createModal = document.getElementById("create-modal");
  const closeCreateBtn = document.getElementById("close-create-btn");
  const existingRoomsWrapper = document.getElementById("existing-rooms-wrapper");
  const existingRoomsList = document.getElementById("existing-rooms-list");
  const createErrorMsg = document.getElementById("create-error-msg");
  const roomTypeCards = document.querySelectorAll(".room-type-card");
  const createRoomNameInput = document.getElementById("create-room-name-input");
  const createRoomSubmitBtn = document.getElementById("create-room-submit-btn");
  let selectedRoomType = "temporary";
  let isCreatingRoom = false;

  const joinModal = document.getElementById("join-modal");
  const closeJoinBtn = document.getElementById("close-join-btn");
  const joinErrorMsg = document.getElementById("join-error-msg");
  const joinRoomsEnterCodeBtn = document.getElementById("join-rooms-enter-code-btn");
  const joinRoomsBarSlot = document.getElementById("join-rooms-bar-slot");
  const joinRoomsSearchBar = document.getElementById("join-rooms-search-bar");
  const joinRoomsCodePanel = document.getElementById("join-rooms-code-panel");
  const joinRoomCodeInput = document.getElementById("join-room-code-input");
  const joinRoomCodeSubmitBtn = document.getElementById("join-room-code-submit-btn");
  const joinRoomCodeCancelBtn = document.getElementById("join-room-code-cancel-btn");
  const joinRoomCodeError = document.getElementById("join-room-code-error");
  const joinRoomsRefreshBtn = document.getElementById("join-rooms-refresh-btn");
  const joinRoomSearchInput = document.getElementById("join-room-search-input");
  const joinRoomSearchClearBtn = document.getElementById("join-room-search-clear-btn");
  const joinRoomsCount = document.getElementById("join-rooms-count");
  const joinRoomsGrid = document.getElementById("join-rooms-grid");
  const joinRoomsEmpty = document.getElementById("join-rooms-empty");
  const roomJoinRequestsStack = document.getElementById("room-join-requests-stack");
  let activeRoomsList = [];
  let activeRoomsFetchSeq = 0;
  let activeRoomsSearchTimer = null;
  let isJoiningByCodeInput = false;
  const pendingJoinRequestCodes = new Set();
  const pendingJoinRequestPublicIds = new Set();
  const hostPendingJoinRequests = new Map();

  const settingsModal = document.getElementById("settings-modal");
  const settingsModalShell = settingsModal?.querySelector(".settings-modal-shell");
  const settingsSidebarCloseBtn = document.getElementById("settings-sidebar-close-btn");
  const settingsBackBtn = document.getElementById("settings-back-btn");
  const closeSettingsBtn = document.getElementById("close-settings-btn");
  const settingsActiveTitle = document.getElementById("settings-active-title");
  const settingsSearchInput = document.getElementById("settings-search-input");
  const settingsSearchEmpty = document.getElementById("settings-search-empty");
  const settingsNavItems = document.querySelectorAll(".settings-nav-item");
  const settingsTabPanels = document.querySelectorAll(".settings-tab-panel");
  const settingsNavCategories = document.querySelectorAll(".settings-nav-category");
  const settingsNavDividers = document.querySelectorAll(".settings-nav-divider");
  const settingsEditProfileBtn = document.getElementById("settings-edit-profile-btn");
  const settingsBodyScroll = document.querySelector(".settings-body-scroll");

  const settingShowOnline = document.getElementById("setting-show-online");
  const settingAllowInvites = document.getElementById("setting-allow-invites");
  const settingShareListening = document.getElementById("setting-share-listening");
  const settingShowActivity = document.getElementById("setting-show-activity");
  const clearLocalCacheBtn = document.getElementById("clear-local-cache-btn");
  const clearCacheStatus = document.getElementById("clear-cache-status");

  const settingMsgSound = document.getElementById("setting-msg-sound");
  const previewMsgSoundBtn = document.getElementById("preview-msg-sound-btn");
  const settingCallSound = document.getElementById("setting-call-sound");
  const previewCallSoundBtn = document.getElementById("preview-call-sound-btn");
  const settingMuteSounds = document.getElementById("setting-mute-sounds");
  const settingUnreadBadge = document.getElementById("setting-unread-badge");
  const settingEmailNotifs = document.getElementById("setting-email-notifs");

  const settingThemeGroup = document.getElementById("setting-theme-group");
  const settingThemeBtns = settingThemeGroup
    ? settingThemeGroup.querySelectorAll(".cs-seg-btn[data-theme]")
    : [];
  const settingsUploadBgBtn = document.getElementById("settings-upload-bg-btn");
  const settingsChangeBgBtn = document.getElementById("settings-change-bg-btn");
  const settingsBgFileInput = document.getElementById("settings-bg-file-input");
  const settingBlurSlider = document.getElementById("setting-blur-slider");
  const settingBlurValue = document.getElementById("setting-blur-value");
  const settingCompactChat = document.getElementById("setting-compact-chat");

  const settingMicSelect = document.getElementById("setting-mic-select");
  const settingCamSelect = document.getElementById("setting-cam-select");
  const settingEchoCancel = document.getElementById("setting-echo-cancel");
  const settingNoiseSuppression = document.getElementById("setting-noise-suppression");
  const settingMuteOnJoin = document.getElementById("setting-mute-on-join");

  const chatSettingWallpaperPresets = document.getElementById("chat-setting-wallpaper-presets");
  const chatSettingWallpaperUrlForm = document.getElementById("chat-setting-wallpaper-url-form");
  const chatSettingWallpaperUrlInput = document.getElementById("chat-setting-wallpaper-url-input");
  const chatSettingWallpaperUploadBtn = document.getElementById("chat-setting-wallpaper-upload-btn");
  const chatSettingWallpaperFileInput = document.getElementById("chat-setting-wallpaper-file-input");
  const chatSettingWallpaperResetBtn = document.getElementById("chat-setting-wallpaper-reset-btn");
  const chatSettingTextSize = document.getElementById("chat-setting-text-size");
  const chatSettingEnterSend = document.getElementById("chat-setting-enter-send");
  const chatSettingLargeEmoji = document.getElementById("chat-setting-large-emoji");
  const chatSettingDmSound = document.getElementById("chat-setting-dm-sound");

  const explorePerksBtn = document.getElementById("explore-perks-btn");
  const premiumPerksStatus = document.getElementById("premium-perks-status");

  const settingReducedMotion = document.getElementById("setting-reduced-motion");
  const settingTextSize = document.getElementById("setting-text-size");
  const settingTextSizeLabel = document.getElementById("setting-text-size-label");
  const settingHighContrast = document.getElementById("setting-high-contrast");

  const settingLanguage = document.getElementById("setting-language");
  const setting24hClock = document.getElementById("setting-24h-clock");

  const settingsWebsiteAddBtn = document.getElementById("settings-website-add-btn");
  const settingsWebsiteForm = document.getElementById("settings-website-form");
  const settingsWebsiteUrlInput = document.getElementById("settings-website-url-input");
  const settingsWebsiteSaveBtn = document.getElementById("settings-website-save-btn");
  const settingsWebsiteSpinner = document.getElementById("settings-website-spinner");
  const settingsWebsiteSaveLabel = document.getElementById("settings-website-save-label");
  const settingsWebsiteCancelBtn = document.getElementById("settings-website-cancel-btn");
  const settingsWebsiteError = document.getElementById("settings-website-error");
  const settingsWebsiteLinksList = document.getElementById("settings-website-links-list");
  const settingsWebsiteEmpty = document.getElementById("settings-website-empty");

  const uaUsernameValue = document.getElementById("ua-username-value");
  const uaEditUsernameBtn = document.getElementById("ua-edit-username-btn");
  const uaEmailValue = document.getElementById("ua-email-value");
  const uaToggleEmailBtn = document.getElementById("ua-toggle-email-btn");
  const uaEditEmailBtn = document.getElementById("ua-edit-email-btn");
  const uaPhoneValue = document.getElementById("ua-phone-value");
  const uaTogglePhoneBtn = document.getElementById("ua-toggle-phone-btn");
  const uaEditPhoneBtn = document.getElementById("ua-edit-phone-btn");
  const uaEditPasswordBtn = document.getElementById("ua-edit-password-btn");
  const uaMfaRow = document.getElementById("ua-mfa-row");
  const uaMfaStatus = document.getElementById("ua-mfa-status");
  const uaDevicesRow = document.getElementById("ua-devices-row");
  const uaDevicesCount = document.getElementById("ua-devices-count");
  const uaBannerPreview = document.getElementById("ua-banner-preview");
  const uaBannerPreviewImg = document.getElementById("ua-banner-preview-img");
  const uaBannerEmptyLabel = document.getElementById("ua-banner-empty-label");
  const uaBannerStatus = document.getElementById("ua-banner-status");
  const uaBannerInput = document.getElementById("ua-banner-input");
  const uaBannerUploadBtn = document.getElementById("ua-banner-upload-btn");
  const uaBannerRemoveBtn = document.getElementById("ua-banner-remove-btn");
  const uaBannerError = document.getElementById("ua-banner-error");

  const uaMiniModal = document.getElementById("ua-mini-modal");
  const closeUaMiniBtn = document.getElementById("close-ua-mini-btn");
  const uaMiniTitle = document.getElementById("ua-mini-title");
  const uaMiniSubtitle = document.getElementById("ua-mini-subtitle");
  const uaMiniForm = document.getElementById("ua-mini-form");
  const uaMiniSingleField = document.getElementById("ua-mini-single-field");
  const uaMiniLabel = document.getElementById("ua-mini-label");
  const uaMiniInput = document.getElementById("ua-mini-input");
  const uaMiniPasswordFields = document.getElementById("ua-mini-password-fields");
  const uaCurrPassWrap = document.getElementById("ua-curr-pass-wrap");
  const uaCurrPassword = document.getElementById("ua-curr-password");
  const uaNewPassword = document.getElementById("ua-new-password");
  const uaConfirmPassword = document.getElementById("ua-confirm-password");
  const uaMiniMfaView = document.getElementById("ua-mini-mfa-view");
  const uaMiniMfaBadge = document.getElementById("ua-mini-mfa-badge");
  const uaMiniDevicesView = document.getElementById("ua-mini-devices-view");
  const uaDeviceName = document.getElementById("ua-device-name");
  const uaDeviceMeta = document.getElementById("ua-device-meta");
  const uaMiniError = document.getElementById("ua-mini-error");
  const uaMiniCancelBtn = document.getElementById("ua-mini-cancel-btn");
  const uaMiniSaveBtn = document.getElementById("ua-mini-save-btn");

  const deleteAccountBtn = document.getElementById("delete-account-btn");
  const deleteConfirmModal = document.getElementById("delete-confirm-modal");
  const closeDeleteConfirmBtn = document.getElementById("close-delete-confirm-btn");
  const deleteConfirmInput = document.getElementById("delete-confirm-input");
  const deleteConfirmError = document.getElementById("delete-confirm-error");
  const deleteConfirmCancelBtn = document.getElementById("delete-confirm-cancel-btn");
  const deleteConfirmSubmitBtn = document.getElementById("delete-confirm-submit-btn");

  const profileViewModal = document.getElementById("profile-view-modal");
  const profileViewCard = document.getElementById("profile-view-card");
  const profileViewBanner = document.getElementById("profile-view-banner");
  const profileViewBannerImg = document.getElementById("profile-view-banner-img");
  const pvSettingsBtn = document.getElementById("pv-settings-btn");
  const pvBannerEditBtn = document.getElementById("pv-banner-edit-btn");
  const pvBannerInput = document.getElementById("pv-banner-input");
  const closeProfileViewBtn = document.getElementById("close-profile-view-btn");
  const profileViewAvatar = document.getElementById("profile-view-avatar");
  const pvAvatarOverlay = document.getElementById("pv-avatar-overlay");
  const pvAvatarInput = document.getElementById("pv-avatar-input");
  const profileViewStatusDot = document.getElementById("profile-view-status-dot");
  const profileViewStatusIcon = document.getElementById("profile-view-status-icon");
  const pvPresenceMenu = document.getElementById("pv-presence-menu");
  const pvPresenceOptions = pvPresenceMenu
    ? pvPresenceMenu.querySelectorAll(".pv-presence-option")
    : [];
  const profileViewStatusPill = document.getElementById("profile-view-status-pill");
  const profileViewStatusText = document.getElementById("profile-view-status-text");
  const pvStatusInput = document.getElementById("pv-status-input");
  const profileViewDisplayName = document.getElementById("profile-view-display-name");
  const pvNameInput = document.getElementById("pv-name-input");
  const profileViewActivitySection = document.getElementById("profile-view-activity-section");
  const profileViewActivityCard = document.getElementById("profile-view-activity-card");
  const profileViewMetaRow = document.getElementById("profile-view-meta-row");
  const profileViewUsername = document.getElementById("profile-view-username");
  const profileViewPronounsWrap = document.getElementById("profile-view-pronouns-wrap");
  const profileViewPronounsSep = document.getElementById("profile-view-pronouns-sep");
  const profileViewPronouns = document.getElementById("profile-view-pronouns");
  const pvPronounsInput = document.getElementById("pv-pronouns-input");
  const pvCountryWrap = document.getElementById("pv-country-wrap");
  const profileViewMetaSep = document.getElementById("profile-view-meta-sep");
  const profileViewCountry = document.getElementById("profile-view-country");
  const pvCountryInput = document.getElementById("pv-country-input");
  const pvGenresWrap = document.getElementById("pv-genres-wrap");
  const profileViewGenres = document.getElementById("profile-view-genres");
  const pvGenresInput = document.getElementById("pv-genres-input");
  const profileViewSections = document.getElementById("profile-view-sections");
  const profileViewBioSection = document.getElementById("profile-view-bio-section");
  const pvBioCounter = document.getElementById("pv-bio-counter");
  const profileViewBio = document.getElementById("profile-view-bio");
  const pvBioInput = document.getElementById("pv-bio-input");
  const profileViewMemberSection = document.getElementById("profile-view-member-section");
  const profileViewMemberSince = document.getElementById("profile-view-member-since");
  const profileViewSpotifySection = document.getElementById("profile-view-spotify-section");
  const profileViewSpotifyArt = document.getElementById("profile-view-spotify-art");
  const profileViewSpotifyArtPlaceholder = document.getElementById("profile-view-spotify-art-placeholder");
  const profileViewSpotifySong = document.getElementById("profile-view-spotify-song");
  const profileViewSpotifyArtist = document.getElementById("profile-view-spotify-artist");
  const profileViewConnectionsSection = document.getElementById("profile-view-connections-section");
  const profileViewSocialLinks = document.getElementById("profile-view-social-links");
  const profileViewSpotifyConnRow = document.getElementById("profile-view-spotify-conn-row");
  const uaBlockedList = document.getElementById("ua-blocked-list");
  const pvSaveBar = document.getElementById("pv-save-bar");
  const pvErrorMsg = document.getElementById("pv-error-msg");
  const pvCancelBtn = document.getElementById("pv-cancel-btn");
  const pvSaveBtn = document.getElementById("pv-save-btn");
  const pvFriendActionWrap = document.getElementById("pv-friend-action-wrap");
  const pvFriendBtn = document.getElementById("pv-friend-btn");
  const jammingGlobalToast = document.getElementById("cliko-global-toast");

  const helpModal = document.getElementById("help-modal");
  const closeHelpModalBtn = document.getElementById("close-help-modal-btn");
  const helpFaqTriggers = document.querySelectorAll(".help-faq-trigger");
  const helpFeedbackForm = document.getElementById("help-feedback-form");
  const helpFeedbackInput = document.getElementById("help-feedback-input");
  const helpFeedbackToast = document.getElementById("help-feedback-toast");

  const accountListeningPill = document.getElementById("account-listening-pill");
  const dropdownListeningBadges = document.querySelectorAll(".dropdown-listening-badge");
  const p1ListeningBadge = document.getElementById("p1-listening-badge");
  const p2ListeningBadge = document.getElementById("p2-listening-badge");

  let uaEmailRevealed = false;
  let uaPhoneRevealed = false;
  let uaMiniMode = "";
  let activeSettingsTab = "account";
  let isProfileViewEditing = false;
  let profileViewTargetUser = null;
  let uaBlockedUsers = [];
  let uaBlockedLoadSeq = 0;
  let partnerProfileData = null;
  let globalToastTimer = null;
  let pvOriginal = {
    profilePic: "img/dev.jpg",
    bannerUrl: "",
    fullName: "",
    status: "",
    pronouns: "",
    country: "",
    favoriteGenre: "",
    bio: "",
  };
  let pvDraft = { ...pvOriginal };
  let helpFeedbackToastTimer = null;
  const SPOTIFY_POLL_INTERVAL_MS = 18000;
  let spotifyPollTimer = null;
  let currentSpotifyTrack = null;
  let partnerSpotifyTrack = null;
  let spotifyErrorText = "";

  const SETTINGS_STORAGE_KEY = "jamming_settings";
  const DEFAULT_SETTINGS = {
    theme: "default",
    showOnlineStatus: true,
    allowRoomInvites: true,
    shareListeningActivity: true,
    newMessageSound: true,
    incomingCallSound: true,
    muteAllSounds: false,
    unreadBadgeEnabled: true,
    emailNotifications: true,
    glassBlurPx: 28,
    compactChatMode: false,
    micDeviceId: "",
    camDeviceId: "",
    echoCancellation: true,
    noiseSuppression: true,
    muteMicOnJoin: false,
    reducedMotion: false,
    textSize: "default",
    highContrastText: false,
    language: "en",
    use24hClock: false,
  };
  const SETTINGS_TAB_TITLES = {
    account: "User Account",
    privacy: "Privacy & Data",
    notifications: "Notifications",
    chat: "Chat settings",
    appearance: "Appearance",
    voice: "Voice & Video",
    premium: "Premium",
    accessibility: "Accessibility",
    language: "Language & Time",
    connections: "Connections",
  };
  const CHAT_SETTINGS_STORAGE_KEY = "jamming_chat_settings";
  const DEFAULT_CHAT_SETTINGS = {
    defaultWallpaper: { type: "preset", value: "midnight-navy" },
    textSize: "default",
    enterToSend: true,
    largeEmojiOnly: true,
    dmNotificationSounds: true,
  };
  let chatSettings = { ...DEFAULT_CHAT_SETTINGS };
  try {
    const rawChatSettings = localStorage.getItem(CHAT_SETTINGS_STORAGE_KEY);
    if (rawChatSettings) {
      const parsedChat = JSON.parse(rawChatSettings);
      chatSettings = {
        ...DEFAULT_CHAT_SETTINGS,
        ...parsedChat,
        defaultWallpaper:
          parsedChat?.defaultWallpaper && typeof parsedChat.defaultWallpaper === "object"
            ? {
                type: parsedChat.defaultWallpaper.type === "url" ? "url" : "preset",
                value: String(parsedChat.defaultWallpaper.value || "midnight-navy"),
              }
            : { ...DEFAULT_CHAT_SETTINGS.defaultWallpaper },
      };
    }
  } catch (_) {}
  let appSettings = { ...DEFAULT_SETTINGS };
  try {
    const rawSettings = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (rawSettings) {
      appSettings = { ...DEFAULT_SETTINGS, ...JSON.parse(rawSettings) };
    }
  } catch (_) {}
  let audioCtx = null;

  // --- DOM ELEMENTS: ROOM & CHAT ---
  const displayRoomName = document.getElementById("display-room-name");
  const displayRoomCode = document.getElementById("display-room-code");
  const activeRoomBadge = document.getElementById("active-room-badge");
  const roomUsersAnchor = document.getElementById("room-users-anchor");
  const roomUsersBtn = document.getElementById("room-users-btn");
  const roomUsersCount = document.getElementById("room-users-count");
  const roomUsersPopover = document.getElementById("room-users-popover");
  const roomUsersPopoverCount = document.getElementById("room-users-popover-count");
  const roomUsersList = document.getElementById("room-users-list");
  const roomMobileMenuAnchor = document.getElementById("room-mobile-menu-anchor");
  const roomMobileMenuBtn = document.getElementById("room-mobile-menu-btn");
  const roomMobileMenuPopover = document.getElementById("room-mobile-menu-popover");
  const roomMobAppsBtn = document.getElementById("room-mob-apps-btn");
  const roomMobRoomCodeBtn = document.getElementById("room-mob-room-code-btn");
  const roomMobRoomCode = document.getElementById("room-mob-room-code");
  const roomMobParticipantsBtn = document.getElementById("room-mob-participants-btn");
  const roomMobUsersCount = document.getElementById("room-mob-users-count");
  const roomMobParticipantsPanel = document.getElementById("room-mob-participants-panel");
  const roomMobParticipantsList = document.getElementById("room-mob-participants-list");
  const roomMobNotifsBtn = document.getElementById("room-mob-notifs-btn");
  const roomMobNotifBadge = document.getElementById("room-mob-notif-badge");
  const roomMobNotifsPanel = document.getElementById("room-mob-notifs-panel");
  const roomMobNotifsList = document.getElementById("room-mob-notifs-list");
  const roomMobNotifsEmpty = document.getElementById("room-mob-notifs-empty");
  let isRoomMobileMenuOpen = false;
  let copyMobRoomCodeTimer = null;
  const roomParticipants = document.getElementById("room-participants");
  const localCallTile = document.getElementById("local-call-tile");
  const remoteCallTile = document.getElementById("remote-call-tile");
  const p1Avatar = document.getElementById("p1-avatar");
  const p1Name = document.getElementById("p1-name");
  const p2Avatar = document.getElementById("p2-avatar");
  const p2Name = document.getElementById("p2-name");
  const localVideo = document.getElementById("local-video");
  const remoteVideo = document.getElementById("remote-video");
  const callControlsBar = document.getElementById("call-controls-bar");
  const videoCallToggleBtn = document.getElementById("video-call-toggle-btn");
  const micToggleBtn = document.getElementById("mic-toggle-btn");
  const callStatusMsg = document.getElementById("call-status-msg");
  const cinemaCallBubble = document.getElementById("cinema-call-bubble");
  const cinemaRemoteVideo = document.getElementById("cinema-remote-video");
  const cinemaRemoteAvatar = document.getElementById("cinema-remote-avatar");
  const cinemaCutCallBtn = document.getElementById("cinema-cut-call-btn");
  const cinemaLocalBubble = document.getElementById("cinema-local-bubble");
  const cinemaLocalVideo = document.getElementById("cinema-local-video");
  const cinemaLocalAvatar = document.getElementById("cinema-local-avatar");
  const cinemaLocalHideBtn = document.getElementById("cinema-local-hide-btn");
  const showVideoBubblesBtn = document.getElementById("show-video-bubbles-btn");
  const restoreBubblesPill = document.getElementById("restore-bubbles-pill");

  // WebRTC call state
  let localStream = null;
  let remoteStream = null;
  let peerConnection = null;
  let isVideoOn = false;
  let isMicOn = false;
  let isTogglingVideo = false;
  let isTogglingMic = false;
  let partnerInCall = false;
  let isPartnerMicMuted = true;
  let hideCinemaRemoteBubble = false;
  let hideCinemaLocalBubble = false;
  let wasPeerConnected = false;
  let partnerUserId = null;
  let partnerSocketId = null;
  let makingOffer = false;
  let ignoreOffer = false;
  let pendingRenegotiation = false;
  let pendingIceCandidates = [];
  let callStatusTimer = null;
  let autoplayUnlockBound = false;
  let needsCallResync = false;
  let remoteBubbleController = null;
  let localBubbleController = null;

  // Multi-user room state (up to 50 participants, single pinned video, host/shared playback control)
  let currentRoomState = null;
  let pinnedUserId = null;
  let isRoomUsersOpen = false;
  const roomTypingUsers = new Map();
  const roomParticipantMicState = new Map();
  const roomActiveCallers = new Map();
  const roomPeerConnections = new Map();
  let roomPeerAudioBin = null;
  let controlDeniedToastAt = 0;

  const messagesContainer = document.getElementById("messages-container");
  const typingIndicator = document.getElementById("typing-indicator");
  const chatForm = document.getElementById("chat-form");
  const chatInput = document.getElementById("chat-input");

  const gifToggleBtn = document.getElementById("gif-toggle-btn");
  const gifPopover = document.getElementById("gif-picker-popover");
  const gifSearchInput = document.getElementById("gif-search-input");
  const gifGrid = document.getElementById("gif-grid");

  const replyPreviewBar = document.getElementById("reply-preview-bar");
  const replyPreviewAuthor = document.getElementById("reply-preview-author");
  const replyPreviewSnippet = document.getElementById("reply-preview-snippet");
  const cancelReplyBtn = document.getElementById("cancel-reply-btn");

  // --- DOM ELEMENTS: VIDEO PLAYER & CINEMA MODE ---
  const searchInput = document.getElementById("video-url-input");
  const searchBtn = document.getElementById("load-video-btn");
  const clearUrlBtn = document.getElementById("clear-url-btn");
  const navAppsBtn = document.getElementById("nav-apps-btn");
  const localVideoInput = document.getElementById("local-video-input");
  const localFileBanner = document.getElementById("local-file-banner");
  const roomAppsModal = document.getElementById("room-apps-modal");
  const roomAppsCloseBtn = document.getElementById("room-apps-close-btn");
  const roomAppsGrid = document.getElementById("room-apps-grid");
  const roomAppLocalCard = document.getElementById("room-app-local-card");
  const roomQueueToggleBtn = document.getElementById("room-queue-toggle-btn");
  const roomQueueCount = document.getElementById("room-queue-count");
  const roomQueuePanel = document.getElementById("room-queue-panel");
  const roomQueueTotal = document.getElementById("room-queue-total");
  const roomQueueClearBtn = document.getElementById("room-queue-clear-btn");
  const roomQueueList = document.getElementById("room-queue-list");
  const roomQueueEmpty = document.getElementById("room-queue-empty");
  let roomQueue = [];
  let isRoomQueueOpen = false;
  let isRoomAppsOpen = false;
  let activeAppsStageId = null;
  let activeAppsStageCategory = "";
  let roomAppStageEl = null;
  let roomAppStageSearchInput = null;
  let roomAppStageStatusEl = null;
  let roomAppStageResultsEl = null;
  let roomAppStageSubmitBtn = null;
  let appsBrowseAbortController = null;
  let appsBrowseSeq = 0;
  let queueAutoAdvanceInFlight = false;
  let queueAutoAdvanceResetTimer = null;
  let lastLoadMediaAttempt = { url: "", at: 0 };
  let activeStreamCandidates = [];
  let activeStreamCandidateIdx = 0;
  let activeFallbackEmbedUrl = "";
  let triedIframeFallbackForLoad = false;
  let driftSyncTimer = null;
  const videoStage = document.getElementById("video-stage");
  const playPauseBtn = document.getElementById("player-play-pause-btn");
  const timeDisplay = document.getElementById("player-time-display");
  const timelineSlider = document.getElementById("player-timeline");
  const platformBadge = document.getElementById("platform-badge");
  const syncedTabStatusBadge = document.getElementById("synced-tab-status-badge");
  let iframeSyncHint = document.getElementById("iframe-sync-hint");

  const boxTemplate = document.querySelector(".box-template");
  const movieSection = document.querySelector(".movie-section");
  const syncControlsBar = document.getElementById("sync-controls-bar");
  const syncHoverZone = document.getElementById("sync-bar-hover-zone");
  const toggleSyncBarBtn = document.getElementById("toggle-sync-bar-btn");
  const toggleIsolateBtn = document.getElementById("toggle-isolate-btn");
  const modeToggleBtn = document.getElementById("theater-fullscreen-btn");
  const roomChatBox = document.getElementById("room-chat-box");
  const chatTopOverlay = document.getElementById("chat-top-overlay");
  const fsHoverZone = document.getElementById("fs-chat-hover-zone");
  let hideChatTimer = null;
  let isMouseInChatBox = false;
  let isSyncBarHidden = false;
  let hideSyncBarTimer = null;
  let suppressSyncReveal = false;
  let isMouseInSyncBar = false;

  // =========================================================================
  // 1. FULLSCREEN CINEMA MODE, SMOOTH CHAT DRAWER & HIDEABLE SYNC BAR
  // =========================================================================
  function syncChatTopOffset() {
    if (!roomChatBox || !chatTopOverlay) return;
    const h = chatTopOverlay.offsetHeight;
    if (h > 0) {
      roomChatBox.style.setProperty("--chat-top-offset", `${h}px`);
    }
  }

  if (typeof ResizeObserver === "function" && chatTopOverlay) {
    new ResizeObserver(syncChatTopOffset).observe(chatTopOverlay);
  }

  function isCinemaActive() {
    return (
      document.fullscreenElement === boxTemplate ||
      boxTemplate?.classList.contains("cinema-fullscreen")
    );
  }

  function isChatFocused() {
    return Boolean(roomChatBox && roomChatBox.contains(document.activeElement));
  }

  function showFullscreenChat(autoHideIfUnvisited = false) {
    if (!isCinemaActive() || !boxTemplate) return;
    clearTimeout(hideChatTimer);
    boxTemplate.classList.add("chat-peek");
    if (autoHideIfUnvisited && !isMouseInChatBox && !isChatFocused()) {
      hideChatTimer = setTimeout(() => {
        if (isMouseInChatBox || isChatFocused()) return;
        boxTemplate?.classList.remove("chat-peek");
      }, 1500);
    }
  }

  function scheduleHideFullscreenChat(delay = 220) {
    clearTimeout(hideChatTimer);
    hideChatTimer = setTimeout(() => {
      if (isMouseInChatBox || isChatFocused()) return;
      boxTemplate?.classList.remove("chat-peek");
    }, delay);
  }

  async function enterCinemaMode() {
    if (!boxTemplate) return;
    try {
      if (boxTemplate.requestFullscreen) {
        await boxTemplate.requestFullscreen();
      }
    } catch (_) {}
    boxTemplate.classList.add("cinema-fullscreen");
    modeToggleBtn?.classList.add("active");
    if (modeToggleBtn) modeToggleBtn.textContent = "Exit";
    updateCallUI();
    updateMobileBottomNav();
  }

  async function exitCinemaMode() {
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch (_) {}
    }
    clearTimeout(hideChatTimer);
    isMouseInChatBox = false;
    boxTemplate?.classList.remove("cinema-fullscreen", "chat-peek");
    modeToggleBtn?.classList.remove("active");
    if (modeToggleBtn) modeToggleBtn.textContent = "Mode";
    resetCinemaBubblePosition();
    updateCallUI();
    updateMobileBottomNav();
  }

  modeToggleBtn?.addEventListener("click", () => {
    if (isCinemaActive()) exitCinemaMode();
    else enterCinemaMode();
  });

  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) {
      clearTimeout(hideChatTimer);
      isMouseInChatBox = false;
      boxTemplate?.classList.remove("cinema-fullscreen", "chat-peek");
      modeToggleBtn?.classList.remove("active");
      if (modeToggleBtn) modeToggleBtn.textContent = "Mode";
      resetCinemaBubblePosition();
    }
    updateCallUI();
    updateMobileBottomNav();
  });

  fsHoverZone?.addEventListener("mouseenter", () => showFullscreenChat(true));
  fsHoverZone?.addEventListener("mousemove", () => {
    if (!boxTemplate?.classList.contains("chat-peek")) {
      showFullscreenChat(true);
    }
  });
  fsHoverZone?.addEventListener("mouseleave", () => {
    if (!isMouseInChatBox && !isChatFocused()) {
      scheduleHideFullscreenChat(220);
    }
  });
  fsHoverZone?.addEventListener("click", () => showFullscreenChat(false));

  roomChatBox?.addEventListener("mouseenter", () => {
    isMouseInChatBox = true;
    showFullscreenChat(false);
  });
  roomChatBox?.addEventListener("mouseleave", () => {
    isMouseInChatBox = false;
    if (!isChatFocused()) {
      scheduleHideFullscreenChat(220);
    }
  });
  roomChatBox?.addEventListener("focusin", () => {
    if (!isCinemaActive()) return;
    clearTimeout(hideChatTimer);
    boxTemplate?.classList.add("chat-peek");
  });
  roomChatBox?.addEventListener("focusout", () => {
    if (!isCinemaActive()) return;
    requestAnimationFrame(() => {
      if (!isChatFocused() && !isMouseInChatBox) {
        scheduleHideFullscreenChat(220);
      }
    });
  });

  videoStage?.addEventListener("click", () => {
    if (!isCinemaActive()) return;
    if (isChatFocused()) document.activeElement.blur();
    isMouseInChatBox = false;
    clearTimeout(hideChatTimer);
    boxTemplate?.classList.remove("chat-peek");
  });

  chatInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isCinemaActive() && !document.fullscreenElement) {
      e.preventDefault();
      chatInput.blur();
      isMouseInChatBox = false;
      clearTimeout(hideChatTimer);
      boxTemplate?.classList.remove("chat-peek");
    }
  });

  function showSyncBarPeek(autoHideIfUnvisited = false) {
    if (!isSyncBarHidden || !movieSection || !document.body.classList.contains("darkmode")) return;
    clearTimeout(hideSyncBarTimer);
    movieSection.classList.add("sync-bar-peek");
    if (autoHideIfUnvisited && !isMouseInSyncBar && !isDraggingTimeline) {
      hideSyncBarTimer = setTimeout(() => {
        if (isMouseInSyncBar || isDraggingTimeline) return;
        movieSection?.classList.remove("sync-bar-peek");
      }, 1600);
    }
  }

  function scheduleHideSyncBarPeek(delay = 240) {
    clearTimeout(hideSyncBarTimer);
    hideSyncBarTimer = setTimeout(() => {
      if (!isSyncBarHidden || isMouseInSyncBar || isDraggingTimeline) return;
      movieSection?.classList.remove("sync-bar-peek");
    }, delay);
  }

  function setSyncBarHidden(hidden) {
    isSyncBarHidden = Boolean(hidden);
    clearTimeout(hideSyncBarTimer);
    isMouseInSyncBar = false;
    if (!movieSection) return;

    if (isSyncBarHidden) {
      suppressSyncReveal = true;
      setTimeout(() => {
        suppressSyncReveal = false;
      }, 240);
      movieSection.classList.add("sync-bar-hidden");
      movieSection.classList.remove("sync-bar-peek");
      if (toggleSyncBarBtn) {
        toggleSyncBarBtn.textContent = "Show";
        toggleSyncBarBtn.title = "Show Sync Bar";
        toggleSyncBarBtn.classList.add("active");
      }
    } else {
      suppressSyncReveal = false;
      movieSection.classList.remove("sync-bar-hidden", "sync-bar-peek");
      if (toggleSyncBarBtn) {
        toggleSyncBarBtn.textContent = "Hide";
        toggleSyncBarBtn.title = "Hide Sync Bar";
        toggleSyncBarBtn.classList.remove("active");
      }
    }
  }

  toggleSyncBarBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setSyncBarHidden(!isSyncBarHidden);
  });

  syncHoverZone?.addEventListener("mouseenter", () => {
    if (!isSyncBarHidden || suppressSyncReveal) return;
    showSyncBarPeek(true);
  });
  syncHoverZone?.addEventListener("pointerdown", () => {
    if (!isSyncBarHidden || suppressSyncReveal) return;
    showSyncBarPeek(true);
  });

  syncControlsBar?.addEventListener("mouseenter", () => {
    isMouseInSyncBar = true;
    if (isSyncBarHidden) clearTimeout(hideSyncBarTimer);
  });
  syncControlsBar?.addEventListener("mouseleave", () => {
    isMouseInSyncBar = false;
    if (isSyncBarHidden && !isDraggingTimeline) {
      scheduleHideSyncBarPeek(240);
    }
  });

  // Mobile/touch profile dropdown toggle + TV remote / keyboard Enter support
  document.querySelectorAll(".logo").forEach((logoEl) => {
    logoEl.addEventListener("click", (e) => {
      if (e.target.closest(".dropdown-box")) return;
      e.stopPropagation();
      const willOpen = !logoEl.classList.contains("open");
      document.querySelectorAll(".logo.open").forEach((el) => el.classList.remove("open"));
      if (willOpen) logoEl.classList.add("open");
    });
  });

  document.querySelectorAll(".social-trigger").forEach((item) => {
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelectorAll(".logo.open").forEach((el) => el.classList.remove("open"));
      item.closest(".logo")?.blur();
      if (activeRoomCode && currentUser && section2 && getComputedStyle(section2).display !== "none") {
        toggleRoomSocialPopup();
        return;
      }
      navigateTo("/social");
    });
  });

  homeLogoBtn?.addEventListener("click", () => {
    navigateTo("/");
  });

  document.querySelectorAll(".account-trigger").forEach((item) => {
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelectorAll(".logo.open").forEach((el) => el.classList.remove("open"));
      item.closest(".logo")?.blur();
      navigateTo("/account");
    });
  });

  document.querySelectorAll(".help-trigger").forEach((item) => {
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelectorAll(".logo.open").forEach((el) => el.classList.remove("open"));
      item.closest(".logo")?.blur();
      openHelpModal();
    });
  });

  document.querySelectorAll(".settings-trigger").forEach((item) => {
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelectorAll(".logo.open").forEach((el) => el.classList.remove("open"));
      item.closest(".logo")?.blur();
      navigateTo("/settings");
    });
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".logo")) {
      document.querySelectorAll(".logo.open").forEach((el) => el.classList.remove("open"));
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.matches('[role="button"][tabindex="0"]')) {
      e.preventDefault();
      target.click();
    }
  });

  // =========================================================================
  // 2. AUTHENTICATION, CLIENT-SIDE ROUTER & PROFILE SESSION
  // =========================================================================
  function resolveAssetSrc(src, fallback = "img/dev.jpg") {
    const raw = typeof src === "string" && src.trim() ? src.trim() : fallback;
    if (!raw) return `/${fallback.replace(/^\.?\//, "")}`;
    if (/^(?:https?:|data:|blob:|\/)/i.test(raw)) return raw;
    return `/${raw.replace(/^\.?\//, "")}`;
  }

  function normalizeRoutePath(rawPath) {
    if (typeof rawPath !== "string" || !rawPath.trim()) return "/";
    let pathname = rawPath.trim();
    try {
      if (/^https?:\/\//i.test(pathname)) {
        pathname = new URL(pathname).pathname;
      } else {
        pathname = pathname.split(/[?#]/)[0];
      }
    } catch (_) {
      pathname = pathname.split(/[?#]/)[0];
    }
    if (!pathname.startsWith("/")) pathname = `/${pathname}`;
    pathname = pathname.replace(/\/+$/, "") || "/";
    if (pathname === "/jamming.html" || pathname === "/index.html") {
      return "/";
    }
    return pathname;
  }

  function getBaseAppPath() {
    if (activeRoomCode) return `/room/${activeRoomCode}`;
    if (activeSocialView) {
      return activeDmFriendId ? `/social/${encodeURIComponent(activeDmFriendId)}` : "/social";
    }
    return "/";
  }

  function updateMobileBottomNav() {
    if (!mobileBottomNav) return;
    const isLoginVisible = Boolean(loginSection?.classList.contains("active"));
    const isInRoom = Boolean(
      activeRoomCode || (section2 && getComputedStyle(section2).display !== "none")
    );
    const isCinemaFullscreen = Boolean(
      document.fullscreenElement === boxTemplate ||
        boxTemplate?.classList.contains("cinema-fullscreen")
    );
    const isDmThreadOpen = Boolean(sectionSocial?.classList.contains("dm-chat-open"));
    const isSocialVisible = Boolean(
      activeSocialView || (sectionSocial && getComputedStyle(sectionSocial).display !== "none")
    );
    const isSettingsOpen = Boolean(settingsModal?.classList.contains("active"));
    const isSelfAccountOpen = Boolean(
      profileViewModal?.classList.contains("active") && !profileViewTargetUser
    );

    const shouldShow =
      !isLoginVisible &&
      !isInRoom &&
      !isDmThreadOpen &&
      !isCinemaFullscreen;
    mobileBottomNav.hidden = !shouldShow;
    mobileBottomNav.classList.toggle("is-visible", shouldShow);
    mobileBottomNav.setAttribute("aria-hidden", shouldShow ? "false" : "true");

    let activeKey = isInRoom ? "" : "home";
    if (isSettingsOpen) {
      activeKey = "settings";
    } else if (isSelfAccountOpen) {
      activeKey = "profile";
    } else if (isSocialVisible) {
      activeKey = "social";
    }

    [
      [mobileNavHomeBtn, "home"],
      [mobileNavSocialBtn, "social"],
      [mobNavSettingsBtn, "settings"],
      [mobileNavProfileBtn, "profile"],
    ].forEach(([btn, key]) => {
      if (!btn) return;
      const isActive = key === activeKey;
      btn.classList.toggle("active", isActive);
      btn.classList.toggle("is-active", isActive);
      if (isActive) {
        btn.setAttribute("aria-current", "page");
      } else {
        btn.removeAttribute("aria-current");
      }
    });
  }

  function syncNotifPopupOpenClass() {
    document.querySelectorAll(".notif-btn").forEach((btn) => {
      const popup = btn.querySelector(".notif-popup");
      btn.classList.toggle("is-popup-open", Boolean(popup?.classList.contains("show")));
    });
  }

  function closeOpenNotifPopups() {
    document.querySelectorAll(".notif-popup.show").forEach((p) => p.classList.remove("show"));
    document.body?.classList.remove("blur-active");
    syncNotifPopupOpenClass();
  }

  mobileNavHomeBtn?.addEventListener("click", () => {
    closeOpenNotifPopups();
    if (profileViewModal?.classList.contains("active")) {
      closeProfileViewModal();
    }
    if (activeRoomCode) {
      partnerSpotifyTrack = null;
      renderSpotifyPresenceIndicators();
      resetRoomView(true);
    }
    navigateTo("/");
  });

  mobileNavSocialBtn?.addEventListener("click", () => {
    closeOpenNotifPopups();
    if (profileViewModal?.classList.contains("active")) {
      closeProfileViewModal();
    }
    navigateTo("/social");
  });

  mobNavSettingsBtn?.addEventListener("click", () => {
    closeOpenNotifPopups();
    mobNavSettingsBtn.blur();
    if (profileViewModal?.classList.contains("active")) {
      closeProfileViewModal();
    }
    navigateTo("/settings");
  });

  mobileNavProfileBtn?.addEventListener("click", () => {
    closeOpenNotifPopups();
    mobileNavProfileBtn.blur();
    if (profileViewModal?.classList.contains("active") && !profileViewTargetUser) {
      return;
    }
    navigateTo("/account");
  });

  pvSettingsBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeProfileViewModal();
    navigateTo("/settings");
  });

  settingsHelpBtn?.addEventListener("click", () => {
    closeSettingsModal();
    if (normalizeRoutePath(window.location.pathname) === "/settings") {
      window.history.replaceState({}, "", getBaseAppPath());
    }
    updateMobileBottomNav();
    openHelpModal();
  });

  async function syncViewToPath(rawPath, { fromPopState = false, settingsTab = null } = {}) {
    try {
      const seq = ++routeNavSeq;
      const path = normalizeRoutePath(rawPath);
      const roomMatch = path.match(/^\/room\/([^/]+)$/);
      const socialMatch = path.match(/^\/social(?:\/([^/]+))?$/);

      if ((path === "/account" || path === "/settings" || roomMatch || socialMatch) && !currentUser) {
        if (roomMatch && /^\d{6}$/.test(roomMatch[1])) {
          pendingPostAuthRoute = `/room/${roomMatch[1]}`;
        } else if (socialMatch) {
          pendingPostAuthRoute = socialMatch[1] ? `/social/${socialMatch[1]}` : "/social";
        }
        activeSocialView = false;
        activeDmFriendId = null;
        closeDeleteConfirmModal();
        closeHelpModal();
        closeSettingsModal();
        closeProfileViewModal();
        closeSocialUserInfoModal?.();
        createModal?.classList.remove("active");
        joinModal?.classList.remove("active");
        if (sectionSocial) sectionSocial.style.display = "none";
        if (section2) section2.style.display = "none";
        if (section1) section1.style.display = "block";
        loginSection?.classList.add("active");
        if (normalizeRoutePath(window.location.pathname) !== "/") {
          window.history.replaceState({}, "", "/");
        }
        return;
      }

      if (path === "/" || path === "/home") {
        closeDeleteConfirmModal();
        closeHelpModal();
        closeSettingsModal();
        closeProfileViewModal();
        closeSocialUserInfoModal?.();
        createModal?.classList.remove("active");
        joinModal?.classList.remove("active");
        activeSocialView = false;
        activeDmFriendId = null;
        if (sectionSocial) {
          sectionSocial.style.display = "none";
          sectionSocial.classList.remove("dm-chat-open");
        }

        if (fromPopState && activeRoomCode) {
          partnerSpotifyTrack = null;
          renderSpotifyPresenceIndicators();
          resetRoomView(true, true);
          return;
        }

        if (!activeRoomCode) {
          if (section2) section2.style.display = "none";
          if (section1) section1.style.display = "block";
        }
        return;
      }

      if (path === "/account") {
        closeDeleteConfirmModal();
        closeHelpModal();
        closeSettingsModal();
        closeSocialUserInfoModal?.();
        createModal?.classList.remove("active");
        joinModal?.classList.remove("active");

        if (activeRoomCode) {
          if (section1) section1.style.display = "none";
          if (sectionSocial) sectionSocial.style.display = "none";
          if (section2) section2.style.display = "block";
        } else if (activeSocialView) {
          if (section1) section1.style.display = "none";
          if (section2) section2.style.display = "none";
          if (sectionSocial) sectionSocial.style.display = "flex";
        } else {
          if (section2) section2.style.display = "none";
          if (sectionSocial) sectionSocial.style.display = "none";
          if (section1) section1.style.display = "block";
        }

        const alreadySelfAccountOpen =
          profileViewModal?.classList.contains("active") && !profileViewTargetUser;
        if (!alreadySelfAccountOpen) {
          openProfileViewModal();
        }
        return;
      }

      if (path === "/settings") {
        closeHelpModal();
        closeProfileViewModal();
        closeSocialUserInfoModal?.();
        createModal?.classList.remove("active");
        joinModal?.classList.remove("active");

        if (activeRoomCode) {
          if (section1) section1.style.display = "none";
          if (sectionSocial) sectionSocial.style.display = "none";
          if (section2) section2.style.display = "block";
        } else if (activeSocialView) {
          if (section1) section1.style.display = "none";
          if (section2) section2.style.display = "none";
          if (sectionSocial) sectionSocial.style.display = "flex";
        } else {
          if (section2) section2.style.display = "none";
          if (sectionSocial) sectionSocial.style.display = "none";
          if (section1) section1.style.display = "block";
        }

        if (settingsModal?.classList.contains("active")) {
          if (settingsTab) switchSettingsTab(settingsTab);
        } else {
          openAccountSettingsModal("name", settingsTab || "account");
        }
        return;
      }

      if (socialMatch) {
        closeDeleteConfirmModal();
        closeHelpModal();
        closeSettingsModal();
        closeProfileViewModal();
        createModal?.classList.remove("active");
        joinModal?.classList.remove("active");

        if (activeRoomCode) {
          partnerSpotifyTrack = null;
          renderSpotifyPresenceIndicators();
          resetRoomView(true, true);
        }

        activeSocialView = true;
        if (section1) section1.style.display = "none";
        if (section2) section2.style.display = "none";
        if (sectionSocial) sectionSocial.style.display = "flex";
        updateMobileBottomNav();

        let targetFriendId = null;
        if (socialMatch[1]) {
          try {
            targetFriendId = decodeURIComponent(socialMatch[1]);
          } catch (_) {
            targetFriendId = socialMatch[1];
          }
        }
        await openSocialView(targetFriendId, {
          shouldAbort: () => seq !== routeNavSeq,
        });
        return;
      }

      if (roomMatch) {
        const roomId = roomMatch[1];
        closeDeleteConfirmModal();
        closeHelpModal();
        closeSettingsModal();
        closeProfileViewModal();
        closeSocialUserInfoModal?.();
        createModal?.classList.remove("active");
        joinModal?.classList.remove("active");
        activeSocialView = false;
        activeDmFriendId = null;
        if (sectionSocial) {
          sectionSocial.style.display = "none";
          sectionSocial.classList.remove("dm-chat-open");
        }

        if (!/^\d{6}$/.test(roomId)) {
          showGlobalToast("Invalid room code.");
          const fallbackPath = getBaseAppPath();
          if (normalizeRoutePath(window.location.pathname) !== fallbackPath) {
            window.history.replaceState({}, "", fallbackPath);
          }
          if (!activeRoomCode) {
            if (section2) section2.style.display = "none";
            if (section1) section1.style.display = "block";
          }
          return;
        }

        if (activeRoomCode === roomId) {
          if (section1) section1.style.display = "none";
          if (section2) section2.style.display = "block";
          return;
        }

        await joinRoomByCode(roomId, null, {
          shouldAbort: () => seq !== routeNavSeq,
          onError: (errMsg) => {
            if (seq !== routeNavSeq) return;
            showGlobalToast(errMsg || "Unable to join room.");
            const fallbackPath = getBaseAppPath();
            if (normalizeRoutePath(window.location.pathname) !== fallbackPath) {
              window.history.replaceState({}, "", fallbackPath);
            }
            if (!activeRoomCode) {
              if (section2) section2.style.display = "none";
              if (section1) section1.style.display = "block";
            }
            updateMobileBottomNav();
          },
        });
        return;
      }

      const fallbackPath = getBaseAppPath();
      if (normalizeRoutePath(window.location.pathname) !== fallbackPath) {
        window.history.replaceState({}, "", fallbackPath);
      }
      await syncViewToPath(fallbackPath, { fromPopState });
    } finally {
      updateMobileBottomNav();
      saveViewState();
    }
  }

  function navigateTo(path, replace = false, options = {}) {
    const targetPath = normalizeRoutePath(path);
    const currentFull = normalizeRoutePath(window.location.pathname) + window.location.search;
    if (replace) {
      window.history.replaceState({}, "", targetPath);
    } else if (currentFull !== targetPath) {
      window.history.pushState({}, "", targetPath);
    }
    return syncViewToPath(targetPath, options);
  }
  window.navigateTo = navigateTo;

  const mobileNavAvatarImg = mobileNavProfileBtn?.querySelector(".mobile-nav-avatar") || null;
  const mobileNavPlaceholderAvatar = mobileNavAvatarImg?.getAttribute("src") || "";
  let mobileNavAvatarLoadSeq = 0;
  let mobileNavLoadedAvatarSrc = "";

  function resetMobileNavAvatar() {
    mobileNavAvatarLoadSeq++;
    mobileNavLoadedAvatarSrc = "";
    if (mobileNavAvatarImg && mobileNavPlaceholderAvatar) {
      mobileNavAvatarImg.src = mobileNavPlaceholderAvatar;
    }
  }

  function updateMobileNavAvatarAsync(avatarSrc) {
    if (!mobileNavAvatarImg) return;
    if (!avatarSrc) {
      resetMobileNavAvatar();
      return;
    }
    if (
      mobileNavLoadedAvatarSrc === avatarSrc &&
      mobileNavAvatarImg.getAttribute("src") === avatarSrc
    ) {
      return;
    }
    const seq = ++mobileNavAvatarLoadSeq;
    const loader = new Image();
    loader.decoding = "async";
    loader.onload = () => {
      if (seq !== mobileNavAvatarLoadSeq) return;
      mobileNavLoadedAvatarSrc = avatarSrc;
      if (mobileNavAvatarImg.getAttribute("src") !== avatarSrc) {
        mobileNavAvatarImg.src = avatarSrc;
      }
    };
    loader.onerror = () => {
      if (seq !== mobileNavAvatarLoadSeq) return;
      mobileNavLoadedAvatarSrc = "";
      if (mobileNavPlaceholderAvatar) {
        mobileNavAvatarImg.src = mobileNavPlaceholderAvatar;
      }
    };
    loader.src = avatarSrc;
  }

  const updateProfileUI = ({ updateMobileNavAvatar = true } = {}) => {
    if (!currentUser) return;
    const avatarSrc = resolveAssetSrc(currentUser.profilePic, "img/dev.jpg");
    document.querySelectorAll(".user-display-name").forEach((el) => {
      el.textContent = currentUser.fullName;
    });
    document.querySelectorAll(".user-display-avatar:not(.mobile-nav-avatar)").forEach((img) => {
      img.src = avatarSrc;
    });
    if (updateMobileNavAvatar) {
      updateMobileNavAvatarAsync(avatarSrc);
    }
    if (p1Name) p1Name.textContent = currentUser.fullName;
    if (p1Avatar) p1Avatar.src = avatarSrc;
    if (cinemaLocalAvatar) cinemaLocalAvatar.src = avatarSrc;
    renderSpotifyPresenceIndicators();
  };

  function showAuthError(msg) {
    if (!authErrorMsg) return;
    if (!msg) {
      authErrorMsg.classList.remove("show");
      authErrorMsg.textContent = "";
      return;
    }
    showAuthSuccess("");
    authErrorMsg.textContent = msg;
    authErrorMsg.classList.add("show");
  }

  function showAuthSuccess(msg) {
    if (!authSuccessMsg) return;
    if (!msg) {
      authSuccessMsg.classList.remove("show");
      authSuccessMsg.textContent = "";
      return;
    }
    authSuccessMsg.textContent = msg;
    authSuccessMsg.classList.add("show");
  }

  function resetForgotFlow() {
    forgotStep = 1;
    if (forgotStep2) forgotStep2.style.display = "none";
    if (forgotCodeInput) {
      forgotCodeInput.required = false;
      forgotCodeInput.value = "";
    }
    if (forgotNewPasswordInput) {
      forgotNewPasswordInput.required = false;
      forgotNewPasswordInput.value = "";
    }
    if (forgotSubmitBtn) forgotSubmitBtn.textContent = "Send Reset Code";
    showAuthSuccess("");
  }

  function returnToLoginView() {
    forgotForm?.classList.remove("active");
    resetForgotFlow();
    showAuthError("");
    authTabs.forEach((t) => {
      t.classList.toggle("active", t.dataset.tab === "login");
    });
    Object.entries(authForms).forEach(([key, form]) => {
      form?.classList.toggle("active", key === "login");
    });
  }

  const BG_WALLPAPERS = [
    "https://images.unsplash.com/photo-1511447333015-45b65e60f6d5?auto=format&fit=crop&w=1920&q=80",
    "https://images.unsplash.com/photo-1654198340681-a2e0fc449f1b?auto=format&fit=crop&w=1920&q=80",
    "https://images.unsplash.com/photo-1620641788421-7a1c342ea42e?auto=format&fit=crop&w=1920&q=80",
    "https://images.unsplash.com/photo-1658660854207-8886b1d69bb8?auto=format&fit=crop&w=1920&q=80",
    "https://images.unsplash.com/photo-1633218388467-539651dcf81f?auto=format&fit=crop&w=1920&q=80",
    "https://images.unsplash.com/photo-1671519821564-ced7e41ee7ae?auto=format&fit=crop&w=1920&q=80",
    "https://images.unsplash.com/photo-1709377195538-5522ed0f9e10?auto=format&fit=crop&w=1920&q=80",
    "https://images.unsplash.com/photo-1568607689150-17e625c1586e?auto=format&fit=crop&w=1920&q=80",
  ];

  const DEFAULT_WALLPAPER_URL = "/img/image_0aee1e.jpg";
  const CUSTOM_BG_STORAGE_KEY = "jamming_custom_bg_data_url";
  let activeBgLoadSeq = 0;

  function syncLightDefaultBgState() {
    // Keep default wallpaper dark-tinted with zero white flash; never re-enable light-default class
    document.body.classList.remove("is-light-default-bg");
  }

  function applyDefaultAppWallpaper() {
    document.documentElement.style.setProperty("--app-bg-image", `url("${DEFAULT_WALLPAPER_URL}")`);
    document.body.style.setProperty("--app-bg-image", `url("${DEFAULT_WALLPAPER_URL}")`);
    document.documentElement.classList.remove("has-custom-wallpaper");
    document.body.classList.remove("has-custom-wallpaper");
    syncLightDefaultBgState();
  }

  function applyCustomBackgroundDataUrl(dataUrl, { persist = false } = {}) {
    const safe = typeof dataUrl === "string" ? dataUrl.trim() : "";
    if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(safe)) return false;
    const loadSeq = ++activeBgLoadSeq;
    if (!persist) {
      document.documentElement.style.setProperty("--app-bg-image", `url("${safe}")`);
      document.body.style.setProperty("--app-bg-image", `url("${safe}")`);
      document.documentElement.classList.add("has-custom-wallpaper");
      document.body.classList.add("has-custom-wallpaper");
      syncLightDefaultBgState();
    }
    const img = new Image();
    img.onload = () => {
      if (loadSeq !== activeBgLoadSeq) return;
      document.documentElement.style.setProperty("--app-bg-image", `url("${safe}")`);
      document.body.style.setProperty("--app-bg-image", `url("${safe}")`);
      document.documentElement.classList.add("has-custom-wallpaper");
      document.body.classList.add("has-custom-wallpaper");
      syncLightDefaultBgState();
    };
    img.onerror = () => {
      if (loadSeq !== activeBgLoadSeq) return;
      if (!persist) {
        applyDefaultAppWallpaper();
      } else {
        showGlobalToast("Could not load that image file.");
      }
    };
    img.src = safe;
    if (persist) {
      try {
        localStorage.setItem(CUSTOM_BG_STORAGE_KEY, safe);
        showGlobalToast("Custom wallpaper applied.");
      } catch (_) {
        showGlobalToast("Custom wallpaper applied for this session (too large to save).");
      }
    }
    return true;
  }

  function resizeAppWallpaperDataUrl(dataUrl, maxDim = 1920) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (!w || !h) {
          resolve(dataUrl);
          return;
        }
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const cw = Math.max(1, Math.round(w * scale));
        const ch = Math.max(1, Math.round(h * scale));
        try {
          const canvas = document.createElement("canvas");
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(dataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, cw, ch);
          const jpeg = canvas.toDataURL("image/jpeg", 0.86);
          resolve(jpeg.length < dataUrl.length ? jpeg : dataUrl);
        } catch (_) {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  function applyRandomBackground(forceNew = true) {
    if (!forceNew) {
      try {
        const savedCustomBg = localStorage.getItem(CUSTOM_BG_STORAGE_KEY);
        if (savedCustomBg && applyCustomBackgroundDataUrl(savedCustomBg, { persist: false })) {
          return;
        }
      } catch (_) {}
      // Clear any invalid/removed legacy preset index and fall back to /img/image_0aee1e.jpg
      try {
        const rawSavedIdx = localStorage.getItem("jamming_bg_index");
        if (rawSavedIdx !== null) {
          const parsedSavedIdx = Number.parseInt(rawSavedIdx, 10);
          if (
            !Number.isInteger(parsedSavedIdx) ||
            parsedSavedIdx < 0 ||
            parsedSavedIdx >= BG_WALLPAPERS.length
          ) {
            localStorage.removeItem("jamming_bg_index");
          }
        }
      } catch (_) {}
      applyDefaultAppWallpaper();
      return;
    } else {
      try {
        localStorage.removeItem(CUSTOM_BG_STORAGE_KEY);
      } catch (_) {}
    }

    if (!BG_WALLPAPERS.length) {
      applyDefaultAppWallpaper();
      return;
    }
    const rawLast = localStorage.getItem("jamming_bg_index");
    const parsedLast = rawLast !== null ? Number.parseInt(rawLast, 10) : -1;
    const hasValidLast =
      Number.isInteger(parsedLast) && parsedLast >= 0 && parsedLast < BG_WALLPAPERS.length;

    let idx = hasValidLast ? parsedLast : -1;
    if (forceNew || !hasValidLast) {
      if (BG_WALLPAPERS.length === 1) {
        idx = 0;
      } else {
        do {
          idx = Math.floor(Math.random() * BG_WALLPAPERS.length);
        } while (idx === parsedLast);
      }
      localStorage.setItem("jamming_bg_index", String(idx));
    }

    const selectedUrl = BG_WALLPAPERS[idx];
    const loadSeq = ++activeBgLoadSeq;
    const img = new Image();
    img.onload = () => {
      if (loadSeq !== activeBgLoadSeq) return;
      document.documentElement.style.setProperty("--app-bg-image", `url("${selectedUrl}")`);
      document.body.style.setProperty("--app-bg-image", `url("${selectedUrl}")`);
      document.documentElement.classList.add("has-custom-wallpaper");
      document.body.classList.add("has-custom-wallpaper");
      syncLightDefaultBgState();
    };
    img.onerror = () => {
      if (loadSeq !== activeBgLoadSeq) return;
      applyDefaultAppWallpaper();
    };
    img.src = selectedUrl;
  }

  function showGlobalToast(message, durationMs = 3200) {
    if (!jammingGlobalToast) return;
    clearTimeout(globalToastTimer);
    if (!message) {
      jammingGlobalToast.hidden = true;
      jammingGlobalToast.textContent = "";
      return;
    }
    jammingGlobalToast.textContent = message;
    jammingGlobalToast.hidden = false;
    if (durationMs > 0) {
      globalToastTimer = setTimeout(() => {
        jammingGlobalToast.hidden = true;
        jammingGlobalToast.textContent = "";
      }, durationMs);
    }
  }

  let dmNotificationItems = [];
  let roomChatHasUnread = false;
  const seenFriendRequestIds = new Set();

  const VALID_PRESENCE_KEYS = new Set(["online", "benching", "dnd", "ghosted"]);
  const LEGACY_PRESENCE_MAP = {
    idle: "benching",
    invisible: "ghosted",
  };
  const PRESENCE_META = {
    online: {
      label: "Online",
      dotClass: "status-online",
      svg: '<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="5" fill="#22c55e"/></svg>',
    },
    benching: {
      label: "Benching",
      dotClass: "status-benching",
      svg: '<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="5" fill="#f59e0b"/></svg>',
    },
    dnd: {
      label: "Do Not Disturb",
      dotClass: "status-dnd",
      svg: '<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="5" fill="#ef4444"/><rect x="3" y="5.1" width="6" height="1.8" rx="0.9" fill="#0b0c18"/></svg>',
    },
    ghosted: {
      label: "Ghosted",
      dotClass: "status-ghosted",
      svg: '<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="4" fill="none" stroke="#94a3b8" stroke-width="2"/></svg>',
    },
    offline: {
      label: "Offline",
      dotClass: "status-offline",
      svg: '<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="4" fill="none" stroke="#94a3b8" stroke-width="2"/></svg>',
    },
  };

  function formatDmNotifPreview(msg) {
    if (!msg) return "New message";
    if (msg.text) {
      if (/\/room\/\d{6}\b/.test(msg.text)) return "Watch party invite";
      return String(msg.text).trim() || "New message";
    }
    if (msg.mediaUrl) {
      return String(msg.mediaUrl).startsWith("data:") ? "Photo" : "GIF";
    }
    return "New message";
  }

  function resolveDmSenderMetadata(senderId) {
    if (!senderId) return { name: "", username: "", profilePic: "" };
    const conv = Array.isArray(dmConversations)
      ? dmConversations.find((c) => c.friendId === senderId || c.userId === senderId)
      : null;
    if (conv) {
      return {
        name: getDmDisplayName(conv),
        username: String(conv.username || "").trim().replace(/^@+/, ""),
        profilePic: conv.profilePic || "",
      };
    }
    if (partnerProfileData && partnerProfileData.userId === senderId) {
      return {
        name: partnerProfileData.fullName || "Jammer",
        username: String(partnerProfileData.username || "").trim().replace(/^@+/, ""),
        profilePic: partnerProfileData.profilePic || "",
      };
    }
    return { name: "", username: "", profilePic: "" };
  }

  function getUnreadNotificationCount() {
    const dmUnread = dmNotificationItems.reduce((sum, item) => sum + (item.read ? 0 : 1), 0);
    const reqUnread = (Array.isArray(currentUser?.friendRequests)
      ? currentUser.friendRequests
      : []
    ).filter((req) => req?.fromUserId && !seenFriendRequestIds.has(req.fromUserId)).length;
    return dmUnread + reqUnread;
  }

  function updateNotificationBadges() {
    const dndActive = isDndActive();
    const badgeAllowed = !dndActive && appSettings.unreadBadgeEnabled !== false;
    const unreadCount = getUnreadNotificationCount();
    const showDot = badgeAllowed && unreadCount > 0;
    const showCount = badgeAllowed && unreadCount > 0;

    document.querySelectorAll(".notif-btn").forEach((btn) => {
      btn.classList.toggle("has-unread", showDot);
      btn.classList.toggle("has-count", showCount);
      const badgeEl = btn.querySelector(".notif-unread-badge");
      if (badgeEl) {
        if (showCount) {
          badgeEl.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
          badgeEl.hidden = false;
        } else {
          badgeEl.textContent = "0";
          badgeEl.hidden = true;
        }
      }
    });

    if (roomMobNotifsBtn) {
      roomMobNotifsBtn.classList.toggle("has-unread-dot", showDot && !showCount);
    }
    if (roomMobNotifBadge) {
      if (showCount) {
        roomMobNotifBadge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
        roomMobNotifBadge.hidden = false;
      } else {
        roomMobNotifBadge.textContent = "0";
        roomMobNotifBadge.hidden = true;
      }
    }
  }

  function markDmNotificationsRead({ notifId = null, senderId = null, remove = false } = {}) {
    let changed = false;
    if (remove) {
      const next = dmNotificationItems.filter((item) => {
        if (notifId && item.id === notifId) {
          changed = true;
          return false;
        }
        if (senderId && item.senderId === senderId) {
          changed = true;
          return false;
        }
        return true;
      });
      if (changed) dmNotificationItems = next;
    } else {
      dmNotificationItems.forEach((item) => {
        if ((notifId && item.id === notifId) || (senderId && item.senderId === senderId)) {
          if (!item.read) {
            item.read = true;
            changed = true;
          }
        }
      });
    }
    if (changed) renderNotificationsPopup();
    else updateNotificationBadges();
  }

  async function hydrateDmNotificationSender(notifEntry) {
    if (!currentUser?.userId || !notifEntry?.senderId) return;
    try {
      await loadDmConversations();
      const fromConv = resolveDmSenderMetadata(notifEntry.senderId);
      if (fromConv.name) {
        notifEntry.senderName = fromConv.name;
        if (fromConv.username) notifEntry.senderUsername = fromConv.username;
        if (fromConv.profilePic) notifEntry.senderAvatar = fromConv.profilePic;
        renderNotificationsPopup();
        return;
      }
      const res = await fetch(`/api/auth/profile?userId=${encodeURIComponent(notifEntry.senderId)}`, {
        credentials: "include",
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.user) {
        notifEntry.senderName = data.user.fullName || notifEntry.senderName || "Jammer";
        notifEntry.senderUsername = String(data.user.username || "").trim().replace(/^@+/, "");
        notifEntry.senderAvatar = data.user.profilePic || notifEntry.senderAvatar || "";
        renderNotificationsPopup();
      }
    } catch (_) {}
  }

  function handleIncomingDmNotification(msg) {
    if (!currentUser?.userId || !msg?.senderId || msg.senderId === currentUser.userId) return;
    if (isDmFriendMuted(msg.senderId)) return;
    if (Array.isArray(currentUser.blockedUsers) && currentUser.blockedUsers.includes(msg.senderId)) {
      return;
    }

    const notifId = String(msg._id || `${msg.senderId}:${Date.now()}`);
    const senderMeta = resolveDmSenderMetadata(msg.senderId);
    const notifEntry = {
      id: notifId,
      messageId: String(msg._id || ""),
      senderId: msg.senderId,
      senderName: senderMeta.name || "Jammer",
      senderUsername: senderMeta.username || "",
      senderAvatar: senderMeta.profilePic || "",
      preview: formatDmNotifPreview(msg),
      createdAt: msg.createdAt || new Date().toISOString(),
      read: false,
    };

    dmNotificationItems = [
      notifEntry,
      ...dmNotificationItems.filter((item) => item.id !== notifId),
    ].slice(0, 25);

    renderNotificationsPopup();

    if (!senderMeta.name || !senderMeta.username) {
      hydrateDmNotificationSender(notifEntry);
    }

    const dndActive = isDndActive();
    if (
      !dndActive &&
      chatSettings.dmNotificationSounds &&
      appSettings.newMessageSound &&
      !appSettings.muteAllSounds
    ) {
      playNotificationSound("message");
    }
  }

  function populateNotificationList(listEl, emptyEl, { dmItems, requests, onAfterNavigate = null }) {
    if (listEl) {
      listEl.innerHTML = "";
      dmItems.forEach((dmItem) => {
        const itemBtn = document.createElement("button");
        itemBtn.type = "button";
        itemBtn.className = `notif-dm-item${dmItem.read ? "" : " is-unread"}`;
        itemBtn.dataset.notifDmId = dmItem.id;

        const avatar = document.createElement("img");
        avatar.className = "notif-req-avatar";
        avatar.src = resolveAssetSrc(dmItem.senderAvatar, "img/dev.jpg");
        avatar.alt = dmItem.senderName || "Jammer";

        const body = document.createElement("div");
        body.className = "notif-dm-body";

        const text = document.createElement("p");
        text.className = "notif-dm-text";
        const strong = document.createElement("strong");
        strong.textContent = dmItem.senderName || "Jammer";
        text.appendChild(strong);
        text.appendChild(document.createTextNode(`: ${dmItem.preview || "New message"}`));

        const time = document.createElement("span");
        time.className = "notif-dm-time";
        time.textContent = formatTimestamp(dmItem.createdAt);

        body.appendChild(text);
        body.appendChild(time);
        itemBtn.appendChild(avatar);
        itemBtn.appendChild(body);

        itemBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          markDmNotificationsRead({ notifId: dmItem.id, senderId: dmItem.senderId });
          closeOpenNotifPopups();
          if (typeof onAfterNavigate === "function") onAfterNavigate();

          const latestMeta = resolveDmSenderMetadata(dmItem.senderId);
          const cleanUsername = String(
            latestMeta.username || dmItem.senderUsername || ""
          )
            .trim()
            .replace(/^@+/, "");

          if (activeRoomCode) {
            await openRoomSocialToFriend(dmItem.senderId || cleanUsername);
            return;
          }

          const targetRoute = cleanUsername
            ? `/social/${encodeURIComponent(cleanUsername)}`
            : dmItem.senderId
            ? `/social/${encodeURIComponent(dmItem.senderId)}`
            : "/social";
          await navigateTo(targetRoute);
        });

        listEl.appendChild(itemBtn);
      });

      requests.forEach((reqItem) => {
        const item = document.createElement("div");
        item.className = "notif-req-item";

        const avatar = document.createElement("img");
        avatar.className = "notif-req-avatar";
        avatar.src = resolveAssetSrc(reqItem.profilePic, "img/dev.jpg");
        avatar.alt = "";

        const body = document.createElement("div");
        body.className = "notif-req-body";

        const text = document.createElement("p");
        text.className = "notif-req-text";
        const strong = document.createElement("strong");
        strong.textContent = reqItem.fullName || "Jammer";
        text.appendChild(strong);
        text.appendChild(document.createTextNode(" sent you a friend request"));

        const actions = document.createElement("div");
        actions.className = "notif-req-actions";

        const acceptBtn = document.createElement("button");
        acceptBtn.type = "button";
        acceptBtn.className = "notif-accept-btn";
        acceptBtn.textContent = "Accept";
        acceptBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          respondToFriendRequest(reqItem.fromUserId, "accept", acceptBtn, declineBtn);
        });

        const declineBtn = document.createElement("button");
        declineBtn.type = "button";
        declineBtn.className = "notif-decline-btn";
        declineBtn.textContent = "Decline";
        declineBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          respondToFriendRequest(reqItem.fromUserId, "decline", acceptBtn, declineBtn);
        });

        actions.appendChild(acceptBtn);
        actions.appendChild(declineBtn);
        body.appendChild(text);
        body.appendChild(actions);
        item.appendChild(avatar);
        item.appendChild(body);
        listEl.appendChild(item);
      });
    }
    if (emptyEl) {
      emptyEl.style.display = dmItems.length > 0 || requests.length > 0 ? "none" : "block";
    }
  }

  function renderNotificationsPopup() {
    const requests = Array.isArray(currentUser?.friendRequests) ? currentUser.friendRequests : [];
    const dmItems = dmNotificationItems;
    document.querySelectorAll(".notif-btn").forEach((btn) => {
      populateNotificationList(
        btn.querySelector(".notif-popup-list"),
        btn.querySelector(".notif-popup-empty"),
        { dmItems, requests }
      );
    });
    if (roomMobNotifsList || roomMobNotifsEmpty) {
      populateNotificationList(roomMobNotifsList, roomMobNotifsEmpty, {
        dmItems,
        requests,
        onAfterNavigate: () => setRoomMobileMenuOpen(false),
      });
    }
    updateNotificationBadges();
  }

  function respondToFriendRequest(
    fromUserId,
    action,
    acceptBtn,
    declineBtn,
    { fallbackName = "", onSuccess = null } = {}
  ) {
    if (!currentUser?.userId || !fromUserId) return;
    if (acceptBtn) acceptBtn.disabled = true;
    if (declineBtn) declineBtn.disabled = true;

    const reqEntry = (currentUser.friendRequests || []).find((r) => r.fromUserId === fromUserId);
    const senderName = reqEntry?.fullName || fallbackName || "Jammer";

    socket.emit(
      "friend-request-respond",
      { userId: currentUser.userId, fromUserId, action },
      (ack) => {
        if (!currentUser) return;
        if (!ack?.ok) {
          if (acceptBtn) acceptBtn.disabled = false;
          if (declineBtn) declineBtn.disabled = false;
          showGlobalToast(ack?.error || "Could not update friend request.");
          return;
        }
        currentUser.friendRequests = Array.isArray(ack.friendRequests)
          ? ack.friendRequests
          : (currentUser.friendRequests || []).filter((r) => r.fromUserId !== fromUserId);
        if (Array.isArray(ack.friends)) {
          currentUser.friends = ack.friends;
        } else if (action === "accept") {
          const prev = Array.isArray(currentUser.friends) ? currentUser.friends : [];
          if (!prev.includes(fromUserId)) currentUser.friends = [...prev, fromUserId];
        }
        if (Array.isArray(ack.sentFriendRequests)) {
          currentUser.sentFriendRequests = ack.sentFriendRequests;
        }
        localStorage.setItem("jamming_user", JSON.stringify(currentUser));
        renderNotificationsPopup();
        if (profileViewModal?.classList.contains("active") && profileViewTargetUser?.userId === fromUserId) {
          updateProfileFriendButton();
        }
        if (action === "accept") {
          showGlobalToast(`You and ${senderName} are now friends!`);
          if (activeSocialView && !onSuccess) {
            loadDmConversations();
          }
        }
        if (activeSocialView && dmGlobalUserResults.length > 0) {
          renderDmConversationList();
        }
        onSuccess?.(ack);
      }
    );
  }

  let authSessionSeq = 0;
  let proxySessionReadyPromise = null;
  let initialAuthCheckInFlight = false;
  let lastAuthSyncAt = 0;

  function persistCurrentUserLocally(userObj) {
    try {
      if (userObj) {
        localStorage.setItem("jamming_user", JSON.stringify(userObj));
      } else {
        localStorage.removeItem("jamming_user");
      }
    } catch (_) {}
  }

  function ensureProxySessionReady() {
    if (!currentUser?.userId) return Promise.resolve(false);
    if (!proxySessionReadyPromise) {
      proxySessionReadyPromise = syncCurrentUserFromServer({ clearOnUnauthorized: false }).catch(
        () => false
      );
    }
    return proxySessionReadyPromise;
  }

  async function syncCurrentUserFromServer({ clearOnUnauthorized = false } = {}) {
    const reqAuthSeq = authSessionSeq;
    try {
      const res = await fetch("/api/auth/me", {
        credentials: "include",
        cache: "no-store",
      });
      if (reqAuthSeq !== authSessionSeq) return Boolean(currentUser);
      const data = await res.json().catch(() => null);
      if (reqAuthSeq !== authSessionSeq) return Boolean(currentUser);
      const serverUser = data?.user?.userId ? data.user : data?.userId ? data : null;
      if (res.ok && serverUser) {
        const prevUserId = currentUser?.userId || "";
        proxySessionReadyPromise = Promise.resolve(true);
        lastAuthSyncAt = Date.now();
        currentUser =
          prevUserId === serverUser.userId
            ? { ...currentUser, ...serverUser }
            : serverUser;
        persistCurrentUserLocally(currentUser);
        if (
          currentUser?.spotifyConnected &&
          !spotifyPollTimer &&
          !window.JammingNativeBridge?.isDesktopApp
        ) {
          startSpotifyPolling();
        }
        updateProfileUI();
        renderNotificationsPopup();
        if (!prevUserId || prevUserId !== serverUser.userId) {
          socket.emit("register-user");
        }
        if (
          profileViewModal?.classList.contains("active") &&
          !profileViewTargetUser &&
          !hasActiveProfileViewInlineEditor() &&
          !isProfileViewDirty()
        ) {
          initProfileViewDraft();
          populateProfileViewModal();
        }
        if (settingsModal?.classList.contains("active")) {
          populateAccountInfoTab();
          renderConnectionsWebsiteRow();
          if (activeSettingsTab === "account") {
            loadBlockedUsersForUserAccount();
          }
        }
        return true;
      }
      if (clearOnUnauthorized && res.status === 401) {
        currentUser = null;
        proxySessionReadyPromise = null;
        persistCurrentUserLocally(null);
        socket.emit("unregister-user");
        return false;
      }
    } catch (_) {}
    return Boolean(currentUser);
  }

  function completeAuth(userObj) {
    authSessionSeq += 1;
    currentUser = userObj;
    proxySessionReadyPromise = userObj?.userId ? Promise.resolve(true) : null;
    lastAuthSyncAt = userObj?.userId ? Date.now() : 0;
    persistCurrentUserLocally(userObj);
    currentSpotifyTrack = null;
    partnerSpotifyTrack = null;
    spotifyErrorText = "";
    updateProfileUI();
    renderNotificationsPopup();
    if (currentUser?.userId) {
      socket.disconnect();
      socket.connect();
    }
    renderSpotifyAccountCard();
    returnToLoginView();
    loginSection?.classList.remove("active");
    applyRandomBackground(true);
    stopSpotifyPolling();
    if (pendingPostAuthRoute) {
      const nextRoute = pendingPostAuthRoute;
      pendingPostAuthRoute = null;
      navigateTo(nextRoute);
    } else {
      updateMobileBottomNav();
    }
  }

  applyRandomBackground(false);

  const savedUser = localStorage.getItem("jamming_user");
  if (savedUser) {
    let parsedSavedUser = null;
    try {
      const candidate = JSON.parse(savedUser);
      if (candidate && typeof candidate === "object" && candidate.userId) {
        parsedSavedUser = candidate;
      } else {
        localStorage.removeItem("jamming_user");
      }
    } catch (_) {
      localStorage.removeItem("jamming_user");
    }
    if (parsedSavedUser) {
      currentUser = parsedSavedUser;
      try {
        updateProfileUI({ updateMobileNavAvatar: false });
        renderNotificationsPopup();
      } catch (_) {}
      socket.emit("register-user", { userId: currentUser.userId });
      loginSection?.classList.remove("active");
      updateMobileBottomNav();
    }
  }

  function resetRoomView(emitCallEnd = true, clearPersistedRoom = false) {
    closeRoomSocialPopup();
    if (clearPersistedRoom) clearSavedRoomState();
    endCall(emitCallEnd && Boolean(activeRoomCode && currentUser));
    if (activeRoomCode && currentUser) {
      socket.emit("leave-room", { roomCode: activeRoomCode, user: currentUser });
    }
    if (isCinemaActive()) exitCinemaMode();
    setSyncBarHidden(false);
    activeRoomCode = null;
    currentRoomState = null;
    pinnedUserId = null;
    setRoomUsersPopoverOpen(false);
    setRoomMobileMenuOpen(false);
    setRoomAppsOpen(false);
    closeRoomAppStage();
    setRoomQueueOpen(false);
    lastRestoredWatchQueueOpen = false;
    stopDriftSyncLoop();
    roomQueue = [];
    queueAutoAdvanceInFlight = false;
    clearTimeout(queueAutoAdvanceResetTimer);
    renderRoomQueue();
    clearRoomTypingUsers();
    roomParticipantMicState.clear();
    roomActiveCallers.clear();
    hostPendingJoinRequests.clear();
    renderHostJoinRequestsStack();
    partnerUserId = null;
    partnerSocketId = null;
    partnerProfileData = null;
    if (roomUsersCount) roomUsersCount.textContent = "1";
    if (roomUsersPopoverCount) roomUsersPopoverCount.textContent = "1";
    if (roomMobUsersCount) roomMobUsersCount.textContent = "1";
    if (roomUsersList) roomUsersList.innerHTML = "";
    if (roomMobParticipantsList) roomMobParticipantsList.innerHTML = "";
    updatePlaybackControlUI();
    mediaLoadSeq++;
    pendingSyncState = null;
    currentMediaUrl = "";
    partnerLocalFile = null;
    pickingForPartnerPrompt = false;
    extensionExternalTabOpen = false;
    updateSyncedTabBadge();
    hideLocalFileBanner();
    clearTimeout(typingTimeout);
    clearTimeout(copyRoomCodeTimer);
    clearTimeout(copyMobRoomCodeTimer);
    destroyActivePlayer();
    renderedMessageIds.clear();
    renderedRoomMessages.clear();
    if (messagesContainer) messagesContainer.innerHTML = "";
    if (searchInput) searchInput.value = "";
    activeRoomBadge?.classList.remove("is-copied");
    if (displayRoomName) displayRoomName.textContent = "Room";
    if (displayRoomCode) displayRoomCode.textContent = "------";
    if (roomMobRoomCode) roomMobRoomCode.textContent = "------";
    gifPopover?.classList.remove("show");
    clearReplyTarget();
    partnerSpotifyTrack = null;
    renderSpotifyPresenceIndicators();
    if (typeof resetRoomHubState === "function") resetRoomHubState();
    if (section2) section2.style.display = "none";
    if (section1) section1.style.display = "block";
    updateMobileBottomNav();
  }

  function maskEmail(email) {
    const raw = String(email || "").trim();
    if (!raw) return "";
    const atIdx = raw.indexOf("@");
    if (atIdx <= 0) return "*".repeat(Math.max(8, raw.length));
    const local = raw.slice(0, atIdx);
    const domain = raw.slice(atIdx);
    return `${"*".repeat(Math.max(10, local.length))}${domain}`;
  }

  function maskPhone(phone) {
    const raw = String(phone || "").trim();
    if (!raw) return "";
    if (raw.length <= 4) return "*".repeat(raw.length);
    return `${"*".repeat(Math.max(8, raw.length - 4))}${raw.slice(-4)}`;
  }

  function populateAccountInfoTab() {
    if (!currentUser) return;
    const rawHandle = (currentUser.username || "").trim().replace(/^@+/, "");
    if (uaUsernameValue) {
      uaUsernameValue.textContent = rawHandle ? `@${rawHandle}` : "Not set";
    }

    const rawEmail = (currentUser.email || "").trim();
    if (uaEmailValue && uaToggleEmailBtn) {
      if (rawEmail) {
        uaEmailValue.textContent = uaEmailRevealed ? rawEmail : maskEmail(rawEmail);
        uaToggleEmailBtn.textContent = uaEmailRevealed ? "Hide" : "Reveal";
        uaToggleEmailBtn.style.display = "inline-block";
      } else {
        uaEmailValue.textContent = "Not added";
        uaToggleEmailBtn.style.display = "none";
      }
    }

    const rawPhone = (currentUser.phone || "").trim();
    if (uaPhoneValue && uaTogglePhoneBtn) {
      if (rawPhone) {
        uaPhoneValue.textContent = uaPhoneRevealed ? rawPhone : maskPhone(rawPhone);
        uaTogglePhoneBtn.textContent = uaPhoneRevealed ? "Hide" : "Reveal";
        uaTogglePhoneBtn.style.display = "inline-block";
      } else {
        uaPhoneValue.textContent = "Not added";
        uaTogglePhoneBtn.style.display = "none";
      }
    }

    if (uaMfaStatus) {
      const mfaOn = Boolean(currentUser.mfaEnabled);
      uaMfaStatus.textContent = mfaOn ? "Enabled" : "Disabled";
      uaMfaStatus.classList.toggle("is-enabled", mfaOn);
    }

    if (uaDevicesCount) {
      uaDevicesCount.textContent = "1 device";
    }

    renderSettingsBannerPreview();
    renderSpotifyAccountCard();
    renderSpotifyPresenceIndicators();
    renderBlockedUsersList();
  }

  function getProfileViewSnapshotFromUser() {
    return {
      profilePic: (currentUser?.profilePic || "img/dev.jpg").trim() || "img/dev.jpg",
      bannerUrl: (currentUser?.bannerUrl || "").trim(),
      fullName: (currentUser?.fullName || "").trim(),
      status: (currentUser?.status || "").trim(),
      pronouns: (currentUser?.pronouns || "").trim(),
      country: (currentUser?.country || "").trim(),
      favoriteGenre: (currentUser?.favoriteGenre || "").trim(),
      bio: (currentUser?.bio || "").trim(),
    };
  }

  function isProfileViewDirty() {
    return (
      pvDraft.profilePic !== pvOriginal.profilePic ||
      (pvDraft.bannerUrl || "") !== (pvOriginal.bannerUrl || "") ||
      pvDraft.fullName.trim() !== pvOriginal.fullName.trim() ||
      pvDraft.status.trim() !== pvOriginal.status.trim() ||
      pvDraft.pronouns.trim() !== pvOriginal.pronouns.trim() ||
      pvDraft.country.trim() !== pvOriginal.country.trim() ||
      pvDraft.favoriteGenre.trim() !== pvOriginal.favoriteGenre.trim() ||
      pvDraft.bio.trim() !== pvOriginal.bio.trim()
    );
  }

  function hasActiveProfileViewInlineEditor() {
    return Boolean(
      (pvStatusInput && !pvStatusInput.hidden) ||
        (pvNameInput && !pvNameInput.hidden) ||
        (pvPronounsInput && !pvPronounsInput.hidden) ||
        (pvCountryInput && !pvCountryInput.hidden) ||
        (pvGenresInput && !pvGenresInput.hidden) ||
        (pvBioInput && !pvBioInput.hidden)
    );
  }

  function exitAllProfileViewInlineEditors({ commit = true } = {}) {
    [
      [profileViewStatusText, pvStatusInput, profileViewStatusPill, "status"],
      [profileViewDisplayName, pvNameInput, null, "fullName"],
      [profileViewPronouns, pvPronounsInput, null, "pronouns"],
      [profileViewCountry, pvCountryInput, null, "country"],
      [profileViewGenres, pvGenresInput, null, "favoriteGenre"],
      [profileViewBio, pvBioInput, null, "bio"],
    ].forEach(([disp, inp, pillEl, key]) => {
      if (inp && !inp.hidden) {
        if (commit) {
          pvDraft[key] = inp.value;
        } else {
          inp.value = pvDraft[key] || "";
        }
        inp.hidden = true;
      }
      if (disp) disp.hidden = false;
      if (pillEl) pillEl.classList.remove("is-editing-field");
    });
    if (pvBioCounter) pvBioCounter.hidden = true;
  }

  function closePresenceMenu() {
    if (pvPresenceMenu) pvPresenceMenu.hidden = true;
    profileViewStatusDot?.setAttribute("aria-expanded", "false");
  }

  function openPresenceMenu() {
    if (!isProfileViewEditing || !pvPresenceMenu) return;
    exitAllProfileViewInlineEditors();
    populateProfileViewModal();
    pvPresenceMenu.hidden = false;
    profileViewStatusDot?.setAttribute("aria-expanded", "true");
  }

  function updateProfileViewSaveBar() {
    const shouldShow = isProfileViewEditing && isProfileViewDirty();
    profileViewModal?.classList.toggle("has-changes", shouldShow);
    profileViewCard?.classList.toggle("has-changes", shouldShow);
    pvSaveBar?.setAttribute("aria-hidden", shouldShow ? "false" : "true");
    if (!shouldShow && pvErrorMsg) pvErrorMsg.textContent = "";
  }

  function initProfileViewDraft() {
    if (!currentUser) return;
    pvOriginal = getProfileViewSnapshotFromUser();
    pvDraft = { ...pvOriginal };
    if (pvAvatarInput) pvAvatarInput.value = "";
    if (pvBannerInput) pvBannerInput.value = "";
    if (pvErrorMsg) pvErrorMsg.textContent = "";
    closePresenceMenu();
    exitAllProfileViewInlineEditors({ commit: false });
  }

  function closeUaMiniModal() {
    uaMiniModal?.classList.remove("active");
    uaMiniModal?.setAttribute("aria-hidden", "true");
    if (uaMiniError) uaMiniError.textContent = "";
    uaMiniMode = "";
  }

  function openAccountSettingsModal(_focusTarget = "name", initialTab = "account") {
    if (!currentUser) return loginSection?.classList.add("active");
    uaEmailRevealed = false;
    uaPhoneRevealed = false;
    populateAccountInfoTab();
    syncSettingsControls();
    renderConnectionsWebsiteRow();
    if (settingsSearchInput) {
      settingsSearchInput.value = "";
      filterSettingsSidebar("");
    }
    switchSettingsTab(initialTab);
    settingsModalShell?.classList.remove("is-detail-open");
    settingsModal?.classList.add("active");
    settingsModal?.setAttribute("aria-hidden", "false");
    updateMobileBottomNav();
    setTimeout(() => {
      if (window.matchMedia("(max-width: 600px)").matches) {
        settingsSidebarCloseBtn?.focus();
      } else {
        closeSettingsBtn?.focus();
      }
    }, 40);
  }

  function closeSettingsModal() {
    closeUaMiniModal();
    settingsModalShell?.classList.remove("is-detail-open");
    settingsModal?.classList.remove("active");
    settingsModal?.setAttribute("aria-hidden", "true");
    updateMobileBottomNav();
  }

  function dismissSettingsModal() {
    closeSettingsModal();
    if (normalizeRoutePath(window.location.pathname) === "/settings") {
      navigateTo(getBaseAppPath());
    }
  }

  function parseSafeHttpUrl(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      return parsed.href;
    } catch (_) {
      return "";
    }
  }

  function normalizePresenceKey(raw) {
    const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (LEGACY_PRESENCE_MAP[clean]) return LEGACY_PRESENCE_MAP[clean];
    if (clean === "offline") return "offline";
    return VALID_PRESENCE_KEYS.has(clean) ? clean : "online";
  }

  function getUserPresence(userObj = currentUser) {
    const key = normalizePresenceKey(userObj?.presence);
    return key === "offline" ? "offline" : key;
  }

  function getDisplayPresenceForUser(userObj, { isSelf = false } = {}) {
    if (!userObj) return "offline";
    const key = normalizePresenceKey(userObj.presence);
    if (isSelf) {
      return VALID_PRESENCE_KEYS.has(key) ? key : "online";
    }
    if (userObj.isOnline === false || key === "ghosted" || key === "offline") {
      return "offline";
    }
    return VALID_PRESENCE_KEYS.has(key) ? key : "online";
  }

  function isDndActive() {
    return getUserPresence(currentUser) === "dnd";
  }

  function updatePresenceBadgeEl(badgeEl, labelEl, presenceKey) {
    if (!badgeEl || !labelEl) return;
    const meta = PRESENCE_META[presenceKey] || PRESENCE_META.offline;
    badgeEl.className = `pv-presence-badge ${meta.dotClass}`;
    labelEl.textContent = meta.label;
  }

  function createDmStatusLineEl(userObj) {
    const key = getDisplayPresenceForUser(userObj, { isSelf: false });
    const meta = PRESENCE_META[key] || PRESENCE_META.offline;
    const line = document.createElement("span");
    line.className = `dm-status-line ${meta.dotClass}`;
    const dot = document.createElement("span");
    dot.className = "dm-status-dot";
    dot.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "dm-status-label";
    label.textContent = meta.label;
    line.appendChild(dot);
    line.appendChild(label);
    return line;
  }

  let liveActivityTimerInterval = null;

  function formatElapsedActivityTime(startedAt) {
    const startMs = Number(startedAt);
    if (!Number.isFinite(startMs) || startMs <= 0) return "";
    const totalSec = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)} elapsed` : `${mins}:${pad(secs)} elapsed`;
  }

  function refreshLiveActivityTimers() {
    const nodes = document.querySelectorAll("[data-activity-started-at]");
    let anyVisible = false;
    nodes.forEach((el) => {
      if (el.offsetParent === null) return;
      anyVisible = true;
      el.textContent = formatElapsedActivityTime(el.getAttribute("data-activity-started-at"));
    });
    if (!anyVisible && liveActivityTimerInterval) {
      clearInterval(liveActivityTimerInterval);
      liveActivityTimerInterval = null;
    }
  }

  function ensureLiveActivityTimerRunning() {
    if (liveActivityTimerInterval) return;
    liveActivityTimerInterval = setInterval(refreshLiveActivityTimers, 1000);
  }

  function renderLiveActivitySection(sectionEl, cardEl, activity, { isSelf = false, onCloseModal = null } = {}) {
    if (!sectionEl || !cardEl) return false;
    if (!activity || typeof activity !== "object" || !activity.type) {
      cardEl.innerHTML = "";
      if (sectionEl.id === "profile-view-activity-section") {
        sectionEl.style.display = "none";
      } else {
        sectionEl.hidden = true;
      }
      return false;
    }

    cardEl.innerHTML = "";
    const top = document.createElement("div");
    top.className = "live-activity-top";

    if (activity.type === "room" && activity.roomCode) {
      const safePoster = parseSafeHttpUrl(activity.mediaPoster || "");
      if (safePoster) {
        const img = document.createElement("img");
        img.className = "live-activity-thumb";
        img.src = safePoster;
        img.alt = activity.mediaTitle || activity.roomName || "Room media";
        img.loading = "lazy";
        img.addEventListener("error", () => {
          const fallbackIcon = document.createElement("div");
          fallbackIcon.className = "live-activity-icon";
          fallbackIcon.innerHTML =
            '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
          img.replaceWith(fallbackIcon);
        });
        top.appendChild(img);
      } else {
        const icon = document.createElement("div");
        icon.className = "live-activity-icon";
        icon.setAttribute("aria-hidden", "true");
        icon.innerHTML =
          '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
        top.appendChild(icon);
      }

      const meta = document.createElement("div");
      meta.className = "live-activity-meta";
      const titleEl = document.createElement("span");
      titleEl.className = "live-activity-title";
      titleEl.textContent = activity.roomName
        ? `In a Room — ${activity.roomName}`
        : "In a Room";
      meta.appendChild(titleEl);

      if (activity.mediaTitle) {
        const subEl = document.createElement("span");
        subEl.className = "live-activity-sub";
        subEl.textContent = activity.mediaTitle;
        meta.appendChild(subEl);
      }

      if (activity.startedAt) {
        const timerEl = document.createElement("span");
        timerEl.className = "live-activity-timer";
        timerEl.setAttribute("data-activity-started-at", String(activity.startedAt));
        timerEl.textContent = formatElapsedActivityTime(activity.startedAt);
        meta.appendChild(timerEl);
        ensureLiveActivityTimerRunning();
      }
      top.appendChild(meta);
      cardEl.appendChild(top);

      if (!isSelf && currentUser) {
        const joinBtn = document.createElement("button");
        joinBtn.type = "button";
        joinBtn.className = "live-activity-join-btn";
        const code = String(activity.roomCode);
        if (activeRoomCode && activeRoomCode === code) {
          joinBtn.textContent = "In Room";
          joinBtn.disabled = true;
        } else if (pendingJoinRequestCodes.has(code)) {
          joinBtn.textContent = "Requested";
          joinBtn.disabled = true;
        } else {
          joinBtn.textContent = activity.isMember ? "Join Room" : "Request to Join";
          joinBtn.addEventListener("click", () => {
            if (!currentUser || !code) return;
            joinBtn.disabled = true;
            joinBtn.textContent = activity.isMember ? "Joining..." : "Requesting...";
            socket.emit("room-join-request", { roomCode: code }, async (ack) => {
              if (!ack?.ok) {
                joinBtn.disabled = false;
                joinBtn.textContent = activity.isMember ? "Join Room" : "Request to Join";
                showGlobalToast(ack?.error || "Unable to join room.", 3500);
                return;
              }
              if (ack.status === "approved" && ack.room) {
                pendingJoinRequestCodes.delete(code);
                onCloseModal?.();
                await enterRoom(ack.room);
                emitSpotifyStatusToRoom();
                return;
              }
              if (ack.status === "pending") {
                pendingJoinRequestCodes.add(code);
                joinBtn.textContent = "Requested";
                joinBtn.disabled = true;
                showGlobalToast("Join request sent to the room host!", 3500);
              }
            });
          });
        }
        cardEl.appendChild(joinBtn);
      }
    } else {
      const icon = document.createElement("div");
      icon.className = "live-activity-icon is-browsing";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5a14.5 14.5 0 0 1 0 19M12 2.5a14.5 14.5 0 0 0 0 19"/></svg>';
      top.appendChild(icon);

      const meta = document.createElement("div");
      meta.className = "live-activity-meta";
      const titleEl = document.createElement("span");
      titleEl.className = "live-activity-title";
      titleEl.textContent = activity.label || "Browsing Jamming";
      meta.appendChild(titleEl);
      if (activity.startedAt) {
        const timerEl = document.createElement("span");
        timerEl.className = "live-activity-timer";
        timerEl.setAttribute("data-activity-started-at", String(activity.startedAt));
        timerEl.textContent = formatElapsedActivityTime(activity.startedAt);
        meta.appendChild(timerEl);
        ensureLiveActivityTimerRunning();
      }
      top.appendChild(meta);
      cardEl.appendChild(top);
    }

    if (sectionEl.id === "profile-view-activity-section") {
      sectionEl.style.display = "block";
    } else {
      sectionEl.hidden = false;
    }
    return true;
  }

  function renderPresenceBadge(presenceKey, { editMode = false, forceShow = false } = {}) {
    const key = normalizePresenceKey(presenceKey);
    const meta = PRESENCE_META[key] || PRESENCE_META.offline;
    if (profileViewStatusDot) {
      profileViewStatusDot.className = `profile-view-status-dot ${meta.dotClass}`;
      profileViewStatusDot.title = editMode ? `${meta.label} — Click to change status` : meta.label;
      profileViewStatusDot.setAttribute("aria-label", `Status: ${meta.label}`);
      if (profileViewStatusIcon) {
        profileViewStatusIcon.innerHTML = meta.svg;
      }
      const shouldShow = forceShow || editMode || Boolean(appSettings.showOnlineStatus);
      profileViewStatusDot.style.display = shouldShow ? "inline-flex" : "none";
      profileViewStatusDot.disabled = !editMode;
      profileViewStatusDot.tabIndex = editMode ? 0 : -1;
    }
    pvPresenceOptions.forEach((opt) => {
      const selected = normalizePresenceKey(opt.dataset.presence) === key;
      opt.classList.toggle("is-selected", selected);
      opt.setAttribute("aria-checked", selected ? "true" : "false");
    });
  }

  function formatMemberSince(createdAtValue) {
    if (!createdAtValue) return "";
    const date = new Date(createdAtValue);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      year: "numeric",
    }).format(date);
  }

  function renderLinkifiedBio(container, bioText) {
    if (!container) return;
    container.textContent = "";
    const urlPattern = /https?:\/\/[^\s<>"']+/gi;
    let lastIndex = 0;
    let match;

    while ((match = urlPattern.exec(bioText)) !== null) {
      if (match.index > lastIndex) {
        container.appendChild(document.createTextNode(bioText.slice(lastIndex, match.index)));
      }
      const rawToken = match[0];
      const trimmedToken = rawToken.replace(/[.,!?;:)\]]+$/, "");
      const trailing = rawToken.slice(trimmedToken.length);
      const safeHref = parseSafeHttpUrl(trimmedToken);

      if (safeHref) {
        const anchor = document.createElement("a");
        anchor.className = "profile-view-bio-link";
        anchor.href = safeHref;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        anchor.textContent = trimmedToken;
        container.appendChild(anchor);
      } else {
        container.appendChild(document.createTextNode(trimmedToken));
      }

      if (trailing) {
        container.appendChild(document.createTextNode(trailing));
      }
      lastIndex = urlPattern.lastIndex;
    }

    if (lastIndex < bioText.length) {
      container.appendChild(document.createTextNode(bioText.slice(lastIndex)));
    }
  }

  function updateProfileFriendButton() {
    if (!pvFriendActionWrap || !pvFriendBtn) return;
    const targetId = profileViewTargetUser?.userId || "";
    const viewingOther = Boolean(targetId && currentUser?.userId && targetId !== currentUser.userId);
    if (!viewingOther) {
      pvFriendActionWrap.hidden = true;
      return;
    }

    pvFriendActionWrap.hidden = false;
    const isFriend = Array.isArray(currentUser.friends) && currentUser.friends.includes(targetId);
    const isSent =
      Array.isArray(currentUser.sentFriendRequests) &&
      currentUser.sentFriendRequests.includes(targetId);

    pvFriendBtn.classList.remove("is-friends", "is-pending");
    if (isFriend) {
      pvFriendBtn.textContent = "Friends";
      pvFriendBtn.disabled = true;
      pvFriendBtn.classList.add("is-friends");
    } else if (isSent) {
      pvFriendBtn.textContent = "Request Sent";
      pvFriendBtn.disabled = true;
      pvFriendBtn.classList.add("is-pending");
    } else {
      pvFriendBtn.textContent = "Add Friend";
      pvFriendBtn.disabled = false;
    }
  }

  function resolveSafeBannerUrl(raw) {
    const clean = typeof raw === "string" ? raw.trim() : "";
    if (!clean) return "";
    if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(clean)) {
      return clean;
    }
    return parseSafeHttpUrl(clean);
  }

  function applyBannerImage(containerEl, imgEl, rawUrl, emptyLabelEl = null) {
    const safeUrl = resolveSafeBannerUrl(rawUrl);
    if (containerEl) containerEl.classList.toggle("has-custom-banner", Boolean(safeUrl));
    if (imgEl) {
      if (safeUrl) {
        imgEl.src = safeUrl;
        imgEl.hidden = false;
      } else {
        imgEl.removeAttribute("src");
        imgEl.hidden = true;
      }
    }
    if (emptyLabelEl) emptyLabelEl.hidden = Boolean(safeUrl);
    return Boolean(safeUrl);
  }

  function renderSettingsBannerPreview() {
    const hasBanner = applyBannerImage(
      uaBannerPreview,
      uaBannerPreviewImg,
      currentUser?.bannerUrl || "",
      uaBannerEmptyLabel
    );
    if (uaBannerRemoveBtn) uaBannerRemoveBtn.hidden = !hasBanner;
    if (uaBannerStatus) {
      uaBannerStatus.textContent = hasBanner
        ? "Custom banner active."
        : "Shown behind your profile card header.";
    }
  }

  function populateProfileViewModal() {
    const viewingOther = Boolean(
      profileViewTargetUser &&
        profileViewTargetUser.userId &&
        profileViewTargetUser.userId !== currentUser?.userId
    );
    const activeUser = viewingOther ? profileViewTargetUser : currentUser;
    if (!activeUser) return;

    const editing = !viewingOther && Boolean(isProfileViewEditing);
    const dataSource = editing
      ? pvDraft
      : {
          profilePic: (activeUser.profilePic || "img/dev.jpg").trim() || "img/dev.jpg",
          bannerUrl: (activeUser.bannerUrl || "").trim(),
          fullName: (activeUser.fullName || "").trim(),
          status: (activeUser.status || "").trim(),
          pronouns: (activeUser.pronouns || "").trim(),
          country: (activeUser.country || "").trim(),
          favoriteGenre: (activeUser.favoriteGenre || "").trim(),
          bio: (activeUser.bio || "").trim(),
        };

    profileViewModal?.classList.toggle("is-editing", editing);
    profileViewCard?.classList.toggle("is-editing", editing);

    applyBannerImage(profileViewBanner, profileViewBannerImg, dataSource.bannerUrl || "");
    if (pvBannerEditBtn) pvBannerEditBtn.hidden = !editing;

    if (profileViewAvatar) {
      profileViewAvatar.src = resolveAssetSrc(dataSource.profilePic, "img/dev.jpg");
    }
    if (pvAvatarOverlay) {
      pvAvatarOverlay.tabIndex = editing ? 0 : -1;
    }

    renderPresenceBadge(getDisplayPresenceForUser(activeUser, { isSelf: !viewingOther }), {
      editMode: editing,
      forceShow: viewingOther,
    });

    const cleanStatus = (dataSource.status || "").trim();
    if (profileViewStatusPill && profileViewStatusText) {
      if (editing) {
        profileViewStatusPill.style.display = "inline-flex";
        profileViewStatusPill.setAttribute("role", "button");
        profileViewStatusPill.tabIndex = pvStatusInput?.hidden ? 0 : -1;
        profileViewStatusPill.title = "Click to edit custom status";
        profileViewStatusText.textContent = cleanStatus || "What's in your mind...";
        profileViewStatusText.classList.toggle("is-placeholder", !cleanStatus);
      } else if (cleanStatus) {
        profileViewStatusPill.style.display = "inline-flex";
        profileViewStatusPill.removeAttribute("role");
        profileViewStatusPill.removeAttribute("tabindex");
        profileViewStatusPill.removeAttribute("title");
        profileViewStatusText.textContent = cleanStatus;
        profileViewStatusText.classList.remove("is-placeholder");
      } else {
        profileViewStatusPill.style.display = "none";
        profileViewStatusPill.removeAttribute("role");
        profileViewStatusPill.removeAttribute("tabindex");
        profileViewStatusPill.removeAttribute("title");
        profileViewStatusText.textContent = "";
        profileViewStatusText.classList.remove("is-placeholder");
      }
    }

    const cleanName = (dataSource.fullName || "").trim();
    if (profileViewDisplayName) {
      if (editing) {
        profileViewDisplayName.textContent = cleanName || "Display Name";
        profileViewDisplayName.classList.toggle("is-placeholder", !cleanName);
        profileViewDisplayName.setAttribute("role", "button");
        profileViewDisplayName.tabIndex = 0;
        profileViewDisplayName.title = "Click to edit display name";
      } else {
        profileViewDisplayName.textContent = cleanName || "Jammer";
        profileViewDisplayName.classList.remove("is-placeholder");
        profileViewDisplayName.removeAttribute("role");
        profileViewDisplayName.removeAttribute("tabindex");
        profileViewDisplayName.removeAttribute("title");
      }
    }

    const rawHandle = (activeUser.username || "").trim().replace(/^@+/, "");
    const cleanPronouns = (dataSource.pronouns || "").trim();
    const cleanCountry = (dataSource.country || "").trim();
    if (profileViewUsername) {
      profileViewUsername.textContent = rawHandle ? `@${rawHandle}` : "";
      profileViewUsername.style.display = rawHandle ? "inline" : "none";
    }
    if (profileViewPronounsWrap && profileViewPronouns && profileViewPronounsSep) {
      if (editing) {
        profileViewPronounsWrap.style.display = "inline-flex";
        profileViewPronounsSep.style.display = rawHandle ? "inline" : "none";
        profileViewPronouns.textContent = cleanPronouns || "Add pronouns";
        profileViewPronouns.classList.toggle("is-placeholder", !cleanPronouns);
        profileViewPronouns.setAttribute("role", "button");
        profileViewPronouns.tabIndex = 0;
        profileViewPronouns.title = "Click to edit pronouns";
      } else if (cleanPronouns) {
        profileViewPronounsWrap.style.display = "inline-flex";
        profileViewPronounsSep.style.display = rawHandle ? "inline" : "none";
        profileViewPronouns.textContent = cleanPronouns;
        profileViewPronouns.classList.remove("is-placeholder");
        profileViewPronouns.removeAttribute("role");
        profileViewPronouns.removeAttribute("tabindex");
        profileViewPronouns.removeAttribute("title");
      } else {
        profileViewPronounsWrap.style.display = "none";
        profileViewPronounsSep.style.display = "none";
        profileViewPronouns.textContent = "";
        profileViewPronouns.classList.remove("is-placeholder");
        profileViewPronouns.removeAttribute("role");
        profileViewPronouns.removeAttribute("tabindex");
        profileViewPronouns.removeAttribute("title");
      }
    }
    if (pvCountryWrap && profileViewCountry) {
      if (editing) {
        pvCountryWrap.style.display = "inline-flex";
        profileViewCountry.style.display = "inline";
        profileViewCountry.textContent = cleanCountry || "Add country";
        profileViewCountry.classList.toggle("is-placeholder", !cleanCountry);
        profileViewCountry.setAttribute("role", "button");
        profileViewCountry.tabIndex = 0;
        profileViewCountry.title = "Click to edit country";
      } else if (cleanCountry) {
        pvCountryWrap.style.display = "inline-flex";
        profileViewCountry.style.display = "inline";
        profileViewCountry.textContent = cleanCountry;
        profileViewCountry.classList.remove("is-placeholder");
        profileViewCountry.removeAttribute("role");
        profileViewCountry.removeAttribute("tabindex");
        profileViewCountry.removeAttribute("title");
      } else {
        pvCountryWrap.style.display = "none";
        profileViewCountry.style.display = "none";
        profileViewCountry.textContent = "";
        profileViewCountry.classList.remove("is-placeholder");
        profileViewCountry.removeAttribute("role");
        profileViewCountry.removeAttribute("tabindex");
        profileViewCountry.removeAttribute("title");
      }
    }
    if (profileViewMetaSep) {
      const hasBeforeCountry = Boolean(rawHandle) || editing || Boolean(cleanPronouns);
      profileViewMetaSep.style.display =
        hasBeforeCountry && (editing || Boolean(cleanCountry)) ? "inline" : "none";
    }
    if (profileViewMetaRow) {
      profileViewMetaRow.style.display =
        rawHandle || cleanCountry || cleanPronouns || editing ? "flex" : "none";
    }

    const genres = (dataSource.favoriteGenre || "")
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean);
    if (profileViewGenres) {
      profileViewGenres.innerHTML = "";
      if (genres.length) {
        genres.forEach((genre) => {
          const pill = document.createElement("span");
          pill.className = "profile-view-genre-pill";
          pill.textContent = genre;
          profileViewGenres.appendChild(pill);
        });
      } else if (editing) {
        const placeholder = document.createElement("span");
        placeholder.className = "pv-genres-placeholder is-placeholder";
        placeholder.textContent = "Add favorite genres";
        profileViewGenres.appendChild(placeholder);
      }
      profileViewGenres.style.display = editing || genres.length ? "flex" : "none";
      if (editing) {
        profileViewGenres.setAttribute("role", "button");
        profileViewGenres.tabIndex = 0;
        profileViewGenres.title = "Click to edit favorite genres";
      } else {
        profileViewGenres.removeAttribute("role");
        profileViewGenres.removeAttribute("tabindex");
        profileViewGenres.removeAttribute("title");
      }
    }
    if (pvGenresWrap) {
      pvGenresWrap.style.display = editing || genres.length ? "block" : "none";
    }

    // Section 1: Bio
    const cleanBio = (dataSource.bio || "").trim();
    if (profileViewBioSection && profileViewBio) {
      if (editing) {
        profileViewBioSection.style.display = "block";
        if (cleanBio) {
          profileViewBio.textContent = cleanBio;
          profileViewBio.classList.remove("is-placeholder");
        } else {
          profileViewBio.textContent = "Click to write a short bio...";
          profileViewBio.classList.add("is-placeholder");
        }
        profileViewBio.setAttribute("role", "button");
        profileViewBio.tabIndex = 0;
        profileViewBio.title = "Click to edit bio";
        if (pvBioCounter) {
          pvBioCounter.textContent = `${(pvDraft.bio || "").length} / 160`;
          pvBioCounter.classList.toggle("near-limit", (pvDraft.bio || "").length >= 140);
        }
      } else {
        profileViewBio.classList.remove("is-placeholder");
        profileViewBio.removeAttribute("role");
        profileViewBio.removeAttribute("tabindex");
        profileViewBio.removeAttribute("title");
        if (cleanBio) {
          renderLinkifiedBio(profileViewBio, cleanBio);
          profileViewBioSection.style.display = "block";
        } else {
          profileViewBio.textContent = "";
          profileViewBioSection.style.display = "none";
        }
      }
    }

    updateProfileViewSaveBar();
    updateProfileFriendButton();

    // Section 2: Member Since
    const memberSinceText = formatMemberSince(activeUser.createdAt);
    if (profileViewMemberSection) {
      if (memberSinceText) {
        if (profileViewMemberSince) profileViewMemberSince.textContent = memberSinceText;
        profileViewMemberSection.style.display = "block";
      } else {
        if (profileViewMemberSince) profileViewMemberSince.textContent = "";
        profileViewMemberSection.style.display = "none";
      }
    }

    // Section 3: Live Spotify Listening Card
    const trackForUser = viewingOther
      ? activeUser.userId === partnerUserId
        ? partnerSpotifyTrack
        : null
      : currentSpotifyTrack;
    const allowSpotifyStatus = viewingOther
      ? activeUser.spotifyDisplayAsStatus !== false
      : appSettings.shareListeningActivity && getSpotifyDisplayAsStatus(activeUser);
    const isSpotifyPlaying = Boolean(
      allowSpotifyStatus &&
        activeUser.spotifyConnected &&
        trackForUser?.isPlaying &&
        trackForUser?.title
    );
    if (profileViewSpotifySection) {
      if (isSpotifyPlaying) {
        profileViewSpotifySection.style.display = "block";
        if (profileViewSpotifySong) {
          profileViewSpotifySong.textContent = trackForUser.title;
          profileViewSpotifySong.href =
            parseSafeHttpUrl(trackForUser.songUrl) || "https://open.spotify.com";
        }
        if (profileViewSpotifyArtist) {
          profileViewSpotifyArtist.textContent = trackForUser.artist || "Spotify";
        }
        if (profileViewSpotifyArt && trackForUser.albumArt) {
          profileViewSpotifyArt.src = trackForUser.albumArt;
          profileViewSpotifyArt.alt = `${trackForUser.title} album art`;
          profileViewSpotifyArt.classList.add("visible");
          if (profileViewSpotifyArtPlaceholder) {
            profileViewSpotifyArtPlaceholder.style.display = "none";
          }
        } else {
          if (profileViewSpotifyArt) {
            profileViewSpotifyArt.removeAttribute("src");
            profileViewSpotifyArt.classList.remove("visible");
          }
          if (profileViewSpotifyArtPlaceholder) {
            profileViewSpotifyArtPlaceholder.style.display = "flex";
          }
        }
      } else {
        profileViewSpotifySection.style.display = "none";
      }
    }

    // Section 4: Connections (Social/Website Links + Spotify)
    const socialLinks = getClientSocialLinks(activeUser);
    const hasSpotifyConnection = viewingOther
      ? Boolean(activeUser.spotifyConnected && activeUser.spotifyDisplayOnProfile !== false)
      : Boolean(activeUser.spotifyConnected && getSpotifyDisplayOnProfile(activeUser));

    if (profileViewSocialLinks) {
      profileViewSocialLinks.innerHTML = "";
      socialLinks.forEach((link) => {
        profileViewSocialLinks.appendChild(
          createPublicSocialLinkRow(link, "profile-view-connection-row", "profile-view-connection-left", "profile-view-ext-arrow")
        );
      });
    }

    if (profileViewSpotifyConnRow) {
      if (hasSpotifyConnection) {
        profileViewSpotifyConnRow.href =
          parseSafeHttpUrl(trackForUser?.songUrl) || "https://open.spotify.com";
        profileViewSpotifyConnRow.style.display = "flex";
      } else {
        profileViewSpotifyConnRow.style.display = "none";
      }
    }

    if (profileViewConnectionsSection) {
      profileViewConnectionsSection.style.display =
        socialLinks.length > 0 || hasSpotifyConnection ? "block" : "none";
    }

    renderLiveActivitySection(
      profileViewActivitySection,
      profileViewActivityCard,
      activeUser.activity || null,
      {
        isSelf: !viewingOther,
        onCloseModal: () => closeProfileViewModal(),
      }
    );

    // Apply subtle dividers only between visible info sections & hide wrapper if all empty
    const orderedSections = [
      profileViewBioSection,
      profileViewMemberSection,
      profileViewActivitySection,
      profileViewSpotifySection,
      profileViewConnectionsSection,
    ];
    const visibleSections = orderedSections.filter((el) => el && el.style.display !== "none");
    orderedSections.forEach((el) => el?.classList.remove("has-divider"));
    visibleSections.forEach((el, idx) => {
      if (idx > 0) el.classList.add("has-divider");
    });
    if (profileViewSections) {
      profileViewSections.style.display = visibleSections.length ? "flex" : "none";
    }
    updateProfileViewSaveBar();
  }

  function renderBlockedUsersList() {
    if (!uaBlockedList) return;
    uaBlockedList.innerHTML = "";

    if (uaBlockedUsers.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ua-info-row ua-blocked-empty";
      empty.textContent = "No blocked users";
      uaBlockedList.appendChild(empty);
      return;
    }

    uaBlockedUsers.forEach((blocked) => {
      const targetId = blocked.id || blocked.userId;
      const displayName = blocked.name || blocked.fullName || "Jammer";
      const handle = blocked.username ? `@${String(blocked.username).replace(/^@+/, "")}` : "";

      const row = document.createElement("div");
      row.className = "ua-info-row ua-blocked-row";
      row.dataset.blockedUserId = targetId;

      const userWrap = document.createElement("div");
      userWrap.className = "ua-blocked-user";

      const avatar = document.createElement("img");
      avatar.className = "ua-blocked-avatar";
      avatar.src = resolveAssetSrc(blocked.avatar || blocked.profilePic, "img/dev.jpg");
      avatar.alt = displayName;

      const meta = document.createElement("div");
      meta.className = "ua-blocked-meta";

      const nameEl = document.createElement("span");
      nameEl.className = "ua-blocked-name";
      nameEl.textContent = displayName;
      meta.appendChild(nameEl);

      if (handle) {
        const handleEl = document.createElement("span");
        handleEl.className = "ua-blocked-username";
        handleEl.textContent = handle;
        meta.appendChild(handleEl);
      }

      userWrap.appendChild(avatar);
      userWrap.appendChild(meta);

      const unblockBtn = document.createElement("button");
      unblockBtn.type = "button";
      unblockBtn.className = "ua-edit-btn ua-unblock-btn";
      unblockBtn.textContent = "Unblock";
      unblockBtn.addEventListener("click", async () => {
        if (!currentUser?.userId || !targetId) return;
        unblockBtn.disabled = true;
        try {
          const res = await fetch(`/api/users/unblock/${encodeURIComponent(targetId)}`, {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
              "x-user-id": currentUser.userId,
            },
            body: JSON.stringify({ userId: currentUser.userId }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            showGlobalToast(data.error || "Unable to unblock user.");
            unblockBtn.disabled = false;
            return;
          }
          uaBlockedUsers = Array.isArray(data.blockedUsers)
            ? data.blockedUsers
            : uaBlockedUsers.filter((u) => (u.id || u.userId) !== targetId);
          currentUser = {
            ...currentUser,
            blockedUsers: uaBlockedUsers.map((u) => u.id || u.userId),
          };
          localStorage.setItem("jamming_user", JSON.stringify(currentUser));
          renderBlockedUsersList();
          showGlobalToast(`Unblocked ${displayName}.`);
        } catch (_) {
          showGlobalToast("Could not unblock user.");
          unblockBtn.disabled = false;
        }
      });

      row.appendChild(userWrap);
      row.appendChild(unblockBtn);
      uaBlockedList.appendChild(row);
    });
  }

  async function loadBlockedUsersForUserAccount() {
    if (!currentUser?.userId) {
      uaBlockedUsers = [];
      renderBlockedUsersList();
      return;
    }
    const seq = ++uaBlockedLoadSeq;
    try {
      const res = await fetch(
        `/api/users/blocked?userId=${encodeURIComponent(currentUser.userId)}`,
        { credentials: "include", headers: { "x-user-id": currentUser.userId } }
      );
      if (!res.ok || seq !== uaBlockedLoadSeq) return;
      const data = await res.json().catch(() => ({}));
      uaBlockedUsers = Array.isArray(data.blockedUsers) ? data.blockedUsers : [];
      if (currentUser) {
        currentUser = {
          ...currentUser,
          blockedUsers: uaBlockedUsers.map((u) => u.id || u.userId),
        };
        localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      }
      renderBlockedUsersList();
    } catch (_) {}
  }

  async function syncCreatedAtIfMissing() {
    if (!currentUser?.userId || currentUser.createdAt) return;
    try {
      const res = await fetch(
        `/api/auth/profile?userId=${encodeURIComponent(currentUser.userId)}`,
        { credentials: "include" }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && data?.user && currentUser?.userId === data.user.userId) {
        currentUser = { ...currentUser, ...data.user };
        localStorage.setItem("jamming_user", JSON.stringify(currentUser));
        updateProfileUI();
        if (profileViewModal?.classList.contains("active") && !hasActiveProfileViewInlineEditor()) {
          populateProfileViewModal();
        }
      }
    } catch (_) {}
  }

  function openProfileViewModal() {
    if (!currentUser) return loginSection?.classList.add("active");
    profileViewTargetUser = null;
    isProfileViewEditing = true;
    initProfileViewDraft();
    populateProfileViewModal();
    if (pvSettingsBtn) pvSettingsBtn.hidden = false;
    if (pvBannerEditBtn) pvBannerEditBtn.hidden = false;
    profileViewModal?.classList.add("active");
    profileViewModal?.setAttribute("aria-hidden", "false");
    updateMobileBottomNav();
    setTimeout(() => closeProfileViewBtn?.focus(), 40);
    if (!currentUser.createdAt) {
      syncCreatedAtIfMissing();
    }
    if (currentUser.spotifyConnected && !currentSpotifyTrack) {
      fetchSpotifyNowPlaying();
    }
  }

  async function openOtherUserProfileModal(targetUser) {
    const targetId = typeof targetUser?.userId === "string" ? targetUser.userId.trim() : "";
    if (!targetId) return;
    if (currentUser?.userId && targetId === currentUser.userId) {
      navigateTo("/account");
      return;
    }

    profileViewTargetUser = {
      userId: targetId,
      fullName: targetUser.fullName || "Jammer",
      profilePic: targetUser.profilePic || "img/yuss.jpg",
      bannerUrl: targetUser.bannerUrl || "",
      username: targetUser.username || "",
      pronouns: targetUser.pronouns || "",
      country: targetUser.country || "",
      status: targetUser.status || "",
      presence: targetUser.presence || "offline",
      isOnline: Boolean(targetUser.isOnline),
      activity: targetUser.activity || null,
      website: targetUser.website || "",
      socialLinks: Array.isArray(targetUser.socialLinks) ? targetUser.socialLinks : [],
      favoriteGenre: targetUser.favoriteGenre || "",
      bio: targetUser.bio || "",
      spotifyConnected: Boolean(targetUser.spotifyConnected),
      createdAt: targetUser.createdAt || null,
    };
    isProfileViewEditing = false;
    closePresenceMenu();
    exitAllProfileViewInlineEditors({ commit: false });
    populateProfileViewModal();
    if (pvSettingsBtn) pvSettingsBtn.hidden = true;
    if (pvBannerEditBtn) pvBannerEditBtn.hidden = true;
    profileViewModal?.classList.add("active");
    profileViewModal?.setAttribute("aria-hidden", "false");
    updateMobileBottomNav();
    setTimeout(() => closeProfileViewBtn?.focus(), 40);

    try {
      const viewerQuery = currentUser?.userId ? `&viewerId=${encodeURIComponent(currentUser.userId)}` : "";
      const res = await fetch(
        `/api/auth/profile?userId=${encodeURIComponent(targetId)}${viewerQuery}`,
        { credentials: "include" }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && data?.user && profileViewTargetUser?.userId === targetId) {
        profileViewTargetUser = { ...profileViewTargetUser, ...data.user };
        if (profileViewModal?.classList.contains("active")) {
          populateProfileViewModal();
        }
      }
    } catch (_) {}
  }

  function closeProfileViewModal() {
    closePresenceMenu();
    exitAllProfileViewInlineEditors({ commit: false });
    isProfileViewEditing = false;
    profileViewTargetUser = null;
    profileViewModal?.classList.remove("is-editing", "has-changes");
    profileViewCard?.classList.remove("is-editing", "has-changes");
    pvSaveBar?.setAttribute("aria-hidden", "true");
    if (pvFriendActionWrap) pvFriendActionWrap.hidden = true;
    if (pvErrorMsg) pvErrorMsg.textContent = "";
    profileViewModal?.classList.remove("active");
    profileViewModal?.setAttribute("aria-hidden", "true");
    if (pvSettingsBtn) pvSettingsBtn.hidden = true;
    if (pvBannerEditBtn) pvBannerEditBtn.hidden = true;
    updateMobileBottomNav();
  }

  function dismissProfileViewModal() {
    closeProfileViewModal();
    if (normalizeRoutePath(window.location.pathname) === "/account") {
      navigateTo(getBaseAppPath());
    }
  }

  pvFriendBtn?.addEventListener("click", () => {
    const targetId = profileViewTargetUser?.userId || "";
    if (!currentUser?.userId || !targetId || targetId === currentUser.userId) return;
    const prevSent = Array.isArray(currentUser.sentFriendRequests)
      ? [...currentUser.sentFriendRequests]
      : [];
    if (
      prevSent.includes(targetId) ||
      (Array.isArray(currentUser.friends) && currentUser.friends.includes(targetId))
    ) {
      return;
    }

    currentUser.sentFriendRequests = [...prevSent, targetId];
    localStorage.setItem("jamming_user", JSON.stringify(currentUser));
    updateProfileFriendButton();

    socket.emit(
      "friend-request-send",
      { fromUserId: currentUser.userId, toUserId: targetId },
      (ack) => {
        if (!currentUser) return;
        if (!ack?.ok) {
          currentUser.sentFriendRequests = prevSent;
          localStorage.setItem("jamming_user", JSON.stringify(currentUser));
          updateProfileFriendButton();
          showGlobalToast(ack?.error || "Could not send friend request.");
          return;
        }
        if (ack.status === "friends") {
          currentUser.sentFriendRequests = prevSent;
          const prevFriends = Array.isArray(currentUser.friends) ? currentUser.friends : [];
          if (!prevFriends.includes(targetId)) currentUser.friends = [...prevFriends, targetId];
          localStorage.setItem("jamming_user", JSON.stringify(currentUser));
          updateProfileFriendButton();
        }
      }
    );
  });

  closeProfileViewBtn?.addEventListener("click", dismissProfileViewModal);
  profileViewModal?.addEventListener("click", (e) => {
    if (e.target === profileViewModal) dismissProfileViewModal();
  });

  function resizeAvatarDataUrl(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 256;
          const size = Math.min(maxDim, Math.max(img.width || maxDim, img.height || maxDim));
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");
          if (!ctx) return resolve(dataUrl);
          const scale = Math.max(size / img.width, size / img.height);
          const sw = img.width * scale;
          const sh = img.height * scale;
          ctx.drawImage(img, (size - sw) / 2, (size - sh) / 2, sw, sh);
          const webp = canvas.toDataURL("image/webp", 0.86);
          resolve(webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png"));
        } catch (_) {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  function resizeBannerDataUrl(dataUrl, mimeType = "") {
    return new Promise((resolve) => {
      if (mimeType === "image/gif" && dataUrl.length <= 1400000) {
        return resolve(dataUrl);
      }
      const img = new Image();
      img.onload = () => {
        try {
          const maxWidth = 1200;
          const maxHeight = 450;
          const naturalW = img.width || maxWidth;
          const naturalH = img.height || maxHeight;
          const scale = Math.min(1, maxWidth / naturalW, maxHeight / naturalH);
          const targetW = Math.max(1, Math.round(naturalW * scale));
          const targetH = Math.max(1, Math.round(naturalH * scale));
          const canvas = document.createElement("canvas");
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext("2d");
          if (!ctx) return resolve(dataUrl);
          ctx.drawImage(img, 0, 0, targetW, targetH);
          const webp = canvas.toDataURL("image/webp", 0.84);
          if (webp.startsWith("data:image/webp")) return resolve(webp);
          const jpeg = canvas.toDataURL("image/jpeg", 0.82);
          resolve(jpeg.startsWith("data:image/jpeg") ? jpeg : canvas.toDataURL("image/png"));
        } catch (_) {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve("");
      img.src = dataUrl;
    });
  }

  function processBannerFile(file) {
    return new Promise((resolve) => {
      if (!file || !file.type || !file.type.startsWith("image/")) {
        return resolve({ ok: false, error: "Please choose a valid image file." });
      }
      const reader = new FileReader();
      reader.onerror = () => resolve({ ok: false, error: "Could not read image file." });
      reader.onload = async () => {
        const rawDataUrl = typeof reader.result === "string" ? reader.result : "";
        if (!rawDataUrl) {
          return resolve({ ok: false, error: "Could not read image file." });
        }
        const processed = await resizeBannerDataUrl(rawDataUrl, file.type.toLowerCase());
        if (!processed) {
          return resolve({ ok: false, error: "Could not process image file." });
        }
        if (processed.length > 1450000) {
          return resolve({ ok: false, error: "Image is too large. Please choose a smaller image." });
        }
        resolve({ ok: true, dataUrl: processed });
      };
      reader.readAsDataURL(file);
    });
  }

  function saveAppSettings() {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(appSettings));
    } catch (_) {}
  }

  function refreshChatTimestamps() {
    document.querySelectorAll(".msg-time[data-ts]").forEach((el) => {
      el.textContent = formatTimestamp(el.dataset.ts);
    });
  }

  function playNotificationSound(type = "message", forcePreview = false) {
    if (!forcePreview && (appSettings.muteAllSounds || isDndActive())) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      const now = audioCtx.currentTime;
      const notes =
        type === "call"
          ? [
              { freq: 523.25, delay: 0, dur: 0.14 },
              { freq: 659.25, delay: 0.16, dur: 0.14 },
              { freq: 783.99, delay: 0.32, dur: 0.22 },
            ]
          : [
              { freq: 587.33, delay: 0, dur: 0.09 },
              { freq: 880, delay: 0.09, dur: 0.14 },
            ];
      notes.forEach(({ freq, delay, dur }) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + delay);
        gain.gain.setValueAtTime(0.001, now + delay);
        gain.gain.exponentialRampToValueAtTime(0.08, now + delay + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + delay);
        osc.stop(now + delay + dur + 0.02);
      });
    } catch (_) {}
  }

  const MAX_SOCIAL_LINKS = 8;
  const SOCIAL_DISALLOWED_SCHEMES = new Set([
    "javascript",
    "data",
    "vbscript",
    "file",
    "ftp",
    "blob",
    "about",
    "mailto",
    "tel",
  ]);
  const SOCIAL_GLOBE_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5a14.5 14.5 0 0 1 0 19M12 2.5a14.5 14.5 0 0 0 0 19"/></svg>';
  const SOCIAL_EDIT_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  const SOCIAL_DELETE_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

  let editingSocialLinkId = null;
  let socialLinkSaving = false;

  function normalizeClientSocialUrl(raw) {
    if (typeof raw !== "string") {
      return { ok: false, error: "Please enter a valid http/https website URL." };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: false, error: "Please paste a profile or website link." };
    }
    if (trimmed.length > 500 || /\s/.test(trimmed) || trimmed.startsWith("//")) {
      return { ok: false, error: "Please enter a valid http/https website URL." };
    }
    const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    let candidate = trimmed;
    if (schemeMatch) {
      const scheme = schemeMatch[1].toLowerCase();
      if (scheme === "http" || scheme === "https") {
        if (!/^https?:\/\/[^/]/i.test(trimmed)) {
          return { ok: false, error: "Please enter a valid http/https website URL." };
        }
      } else if (
        SOCIAL_DISALLOWED_SCHEMES.has(scheme) ||
        /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
      ) {
        return { ok: false, error: "Only http:// and https:// links are allowed." };
      } else {
        const afterColon = trimmed.slice(schemeMatch[0].length);
        if (!/^\d{1,5}(?:[/?#]|$)/.test(afterColon)) {
          return { ok: false, error: "Only http:// and https:// links are allowed." };
        }
        candidate = `https://${trimmed}`;
      }
    } else {
      candidate = `https://${trimmed}`;
    }
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, error: "Only http:// and https:// links are allowed." };
      }
      if (parsed.username || parsed.password) {
        return { ok: false, error: "Please remove credentials from the link URL." };
      }
      const host = parsed.hostname.toLowerCase();
      if (!host || !host.includes(".")) {
        return { ok: false, error: "Please enter a valid website URL (e.g. https://example.com)." };
      }
      return {
        ok: true,
        url: candidate,
        domain: host.replace(/^(?:www|m|mobile)\./, ""),
      };
    } catch (_) {
      return { ok: false, error: "Please enter a valid http/https website URL." };
    }
  }

  function sanitizeSocialIconSrc(rawIconUrl) {
    const clean = typeof rawIconUrl === "string" ? rawIconUrl.trim() : "";
    if (!clean || clean.length > 4000) return "";
    if (clean.startsWith("data:image/svg+xml;charset=utf-8,")) return clean;
    return parseSafeHttpUrl(clean);
  }

  function formatDomainFallbackLabel(domain) {
    const clean = String(domain || "").toLowerCase().trim().replace(/^(?:www|m|mobile)\./, "");
    if (!clean) return "Website";
    const parts = clean.split(".").filter(Boolean);
    let stem = parts[0] || clean;
    if (parts.length >= 3 && parts[parts.length - 1].length === 2 && ["co", "com", "org", "net", "gov", "edu", "ac"].includes(parts[parts.length - 2])) {
      stem = parts[parts.length - 3] || stem;
    } else if (parts.length >= 2) {
      stem = parts[parts.length - 2] || stem;
    }
    const words = stem.split(/[-_]+/).filter(Boolean);
    if (!words.length) return "Website";
    return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ").slice(0, 48);
  }

  function getClientSocialLinks(user) {
    const list = Array.isArray(user?.socialLinks) ? user.socialLinks : [];
    const normalized = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const checked = normalizeClientSocialUrl(item.url || "");
      if (!checked.ok) continue;
      const domain = String(item.domain || checked.domain || "").trim().toLowerCase() || checked.domain;
      const label = String(item.label || "").trim() || formatDomainFallbackLabel(domain);
      normalized.push({
        id: String(item.id || "").trim() || checked.url,
        url: checked.url,
        label,
        iconUrl: sanitizeSocialIconSrc(item.iconUrl),
        domain,
      });
      if (normalized.length >= MAX_SOCIAL_LINKS) break;
    }
    if (normalized.length > 0) return normalized;

    const legacyRaw =
      (typeof user?.website === "string" && user.website.trim()) ||
      (typeof user?.socialLink === "string" && user.socialLink.trim()) ||
      "";
    if (legacyRaw) {
      const checked = normalizeClientSocialUrl(legacyRaw);
      if (checked.ok) {
        return [
          {
            id: "legacy-website",
            url: checked.url,
            label: formatDomainFallbackLabel(checked.domain),
            iconUrl: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(checked.domain)}&sz=64`,
            domain: checked.domain,
          },
        ];
      }
    }
    return [];
  }

  function createSocialConnectionIconEl(iconUrl, label) {
    const wrap = document.createElement("span");
    wrap.className = "social-conn-icon";
    const safeIcon = sanitizeSocialIconSrc(iconUrl);
    if (!safeIcon) {
      wrap.innerHTML = SOCIAL_GLOBE_ICON_SVG;
      return wrap;
    }
    const img = document.createElement("img");
    img.src = safeIcon;
    img.alt = `${label || "Website"} icon`;
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => {
      wrap.innerHTML = SOCIAL_GLOBE_ICON_SVG;
    });
    wrap.appendChild(img);
    return wrap;
  }

  function createPublicSocialLinkRow(link, rowClass, leftClass, arrowClass) {
    const anchor = document.createElement("a");
    anchor.className = `${rowClass} social-conn-row`;
    anchor.href = link.url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.title = link.url;

    const left = document.createElement("span");
    left.className = leftClass;
    left.appendChild(createSocialConnectionIconEl(link.iconUrl, link.label));

    const textWrap = document.createElement("span");
    textWrap.className = "social-conn-text";

    const nameEl = document.createElement("span");
    nameEl.className = "social-conn-name";
    nameEl.textContent = link.label || "Website";

    const urlEl = document.createElement("span");
    urlEl.className = "social-conn-url";
    urlEl.textContent = link.url;

    textWrap.appendChild(nameEl);
    textWrap.appendChild(urlEl);
    left.appendChild(textWrap);

    const arrow = document.createElement("span");
    arrow.className = arrowClass;
    arrow.setAttribute("aria-hidden", "true");
    arrow.innerHTML = "&#8599;";

    anchor.appendChild(left);
    anchor.appendChild(arrow);
    return anchor;
  }

  function setSocialLinkError(msg) {
    if (!settingsWebsiteError) return;
    const text = String(msg || "").trim();
    settingsWebsiteError.textContent = text;
    settingsWebsiteError.hidden = !text;
  }

  function setSocialLinkSavingState(saving) {
    socialLinkSaving = Boolean(saving);
    if (settingsWebsiteUrlInput) settingsWebsiteUrlInput.disabled = socialLinkSaving;
    if (settingsWebsiteSaveBtn) settingsWebsiteSaveBtn.disabled = socialLinkSaving;
    if (settingsWebsiteCancelBtn) settingsWebsiteCancelBtn.disabled = socialLinkSaving;
    if (settingsWebsiteSpinner) settingsWebsiteSpinner.hidden = !socialLinkSaving;
    if (settingsWebsiteSaveLabel) {
      settingsWebsiteSaveLabel.textContent = socialLinkSaving ? "Saving..." : "Save";
    }
  }

  function openSocialLinkForm(linkToEdit = null) {
    if (!settingsWebsiteForm || !settingsWebsiteUrlInput) return;
    editingSocialLinkId = linkToEdit?.id || null;
    settingsWebsiteUrlInput.value = linkToEdit?.url || "";
    settingsWebsiteUrlInput.placeholder = "Paste any profile or website link...";
    setSocialLinkError("");
    setSocialLinkSavingState(false);
    settingsWebsiteForm.hidden = false;
    setTimeout(() => {
      settingsWebsiteUrlInput.focus();
      if (linkToEdit?.url) settingsWebsiteUrlInput.select();
    }, 20);
  }

  function closeSocialLinkForm() {
    editingSocialLinkId = null;
    setSocialLinkSavingState(false);
    setSocialLinkError("");
    if (settingsWebsiteUrlInput) settingsWebsiteUrlInput.value = "";
    if (settingsWebsiteForm) settingsWebsiteForm.hidden = true;
  }

  function applyUpdatedSocialUser(data) {
    if (!currentUser) return;
    if (data?.user && typeof data.user === "object") {
      currentUser = { ...currentUser, ...data.user };
    } else if (Array.isArray(data?.socialLinks)) {
      currentUser = {
        ...currentUser,
        socialLinks: data.socialLinks,
        website: data.socialLinks[0]?.url || "",
      };
    }
    localStorage.setItem("jamming_user", JSON.stringify(currentUser));
    renderConnectionsWebsiteRow();
    if (profileViewModal?.classList.contains("active") && !profileViewTargetUser) {
      populateProfileViewModal();
    }
  }

  async function deleteSocialLink(link, btnEl) {
    if (!link?.id || socialLinkSaving) return;
    setSocialLinkError("");
    if (btnEl) btnEl.disabled = true;
    try {
      const res = await fetch(`/api/user/links/${encodeURIComponent(link.id)}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSocialLinkError(data.error || "Could not remove link.");
        return;
      }
      if (editingSocialLinkId === link.id) {
        closeSocialLinkForm();
      }
      applyUpdatedSocialUser(data);
    } catch (_) {
      setSocialLinkError("Server unreachable. Please try again.");
    } finally {
      if (btnEl && btnEl.isConnected) btnEl.disabled = false;
    }
  }

  function renderConnectionsWebsiteRow() {
    if (!settingsWebsiteLinksList || !settingsWebsiteEmpty) return;
    const links = getClientSocialLinks(currentUser);
    settingsWebsiteLinksList.innerHTML = "";

    links.forEach((link) => {
      const row = document.createElement("div");
      row.className = "settings-website-link-row";

      const anchor = document.createElement("a");
      anchor.className = "settings-website-link-anchor";
      anchor.href = link.url;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.title = link.url;
      anchor.appendChild(createSocialConnectionIconEl(link.iconUrl, link.label));

      const textWrap = document.createElement("span");
      textWrap.className = "social-conn-text";

      const nameEl = document.createElement("span");
      nameEl.className = "social-conn-name";
      nameEl.textContent = link.label || "Website";

      const urlEl = document.createElement("span");
      urlEl.className = "social-conn-url";
      urlEl.textContent = link.url;

      textWrap.appendChild(nameEl);
      textWrap.appendChild(urlEl);
      anchor.appendChild(textWrap);

      const actions = document.createElement("div");
      actions.className = "settings-website-row-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "settings-website-icon-btn";
      editBtn.setAttribute("aria-label", `Edit ${link.label || "link"}`);
      editBtn.title = "Edit link";
      editBtn.innerHTML = SOCIAL_EDIT_ICON_SVG;
      editBtn.addEventListener("click", () => openSocialLinkForm(link));

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "settings-website-icon-btn is-delete";
      deleteBtn.setAttribute("aria-label", `Delete ${link.label || "link"}`);
      deleteBtn.title = "Delete link";
      deleteBtn.innerHTML = SOCIAL_DELETE_ICON_SVG;
      deleteBtn.addEventListener("click", () => deleteSocialLink(link, deleteBtn));

      actions.appendChild(editBtn);
      actions.appendChild(deleteBtn);

      row.appendChild(anchor);
      row.appendChild(actions);
      settingsWebsiteLinksList.appendChild(row);
    });

    const hasLinks = links.length > 0;
    settingsWebsiteLinksList.hidden = !hasLinks;
    settingsWebsiteEmpty.style.display = hasLinks ? "none" : "block";

    if (settingsWebsiteAddBtn) {
      const atLimit = links.length >= MAX_SOCIAL_LINKS;
      settingsWebsiteAddBtn.disabled = atLimit;
      settingsWebsiteAddBtn.title = atLimit
        ? `Maximum of ${MAX_SOCIAL_LINKS} links reached`
        : "Add a website or social link";
    }
  }

  async function populateMediaDevices() {
    if (!navigator.mediaDevices?.enumerateDevices || !settingMicSelect || !settingCamSelect) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter((d) => d.kind === "audioinput");
      const cams = devices.filter((d) => d.kind === "videoinput");

      const fillSelect = (selectEl, list, fallbackLabel, currentVal) => {
        selectEl.innerHTML = "";
        const defOpt = document.createElement("option");
        defOpt.value = "";
        defOpt.textContent = fallbackLabel;
        selectEl.appendChild(defOpt);
        list.forEach((dev, idx) => {
          const opt = document.createElement("option");
          opt.value = dev.deviceId || "";
          opt.textContent = dev.label || `${fallbackLabel} ${idx + 1}`;
          selectEl.appendChild(opt);
        });
        selectEl.value = list.some((d) => d.deviceId === currentVal) ? currentVal : "";
      };

      fillSelect(
        settingMicSelect,
        mics,
        mics.length ? "System Default Microphone" : "No microphone detected / Permission needed",
        appSettings.micDeviceId
      );
      fillSelect(
        settingCamSelect,
        cams,
        cams.length ? "System Default Camera" : "No camera detected / Permission needed",
        appSettings.camDeviceId
      );
    } catch (_) {}
  }

  function syncSettingsControls() {
    if (settingShowOnline) settingShowOnline.checked = Boolean(appSettings.showOnlineStatus);
    if (settingAllowInvites) settingAllowInvites.checked = Boolean(appSettings.allowRoomInvites);
    if (settingShareListening) settingShareListening.checked = Boolean(appSettings.shareListeningActivity);
    if (settingShowActivity) {
      settingShowActivity.checked = currentUser?.privacy?.showActivity !== false;
    }

    if (settingMsgSound) settingMsgSound.checked = Boolean(appSettings.newMessageSound);
    if (settingCallSound) settingCallSound.checked = Boolean(appSettings.incomingCallSound);
    if (settingMuteSounds) settingMuteSounds.checked = Boolean(appSettings.muteAllSounds);
    if (settingUnreadBadge) settingUnreadBadge.checked = Boolean(appSettings.unreadBadgeEnabled);
    if (settingEmailNotifs) settingEmailNotifs.checked = Boolean(appSettings.emailNotifications);

    const currentTheme = appSettings.theme === "retro" ? "retro" : "default";
    settingThemeBtns.forEach((btn) => {
      const active = btn.dataset.theme === currentTheme;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    const blurPx = Math.min(36, Math.max(12, Number(appSettings.glassBlurPx) || 28));
    if (settingBlurSlider) settingBlurSlider.value = String(blurPx);
    if (settingBlurValue) settingBlurValue.textContent = `${blurPx}px`;
    if (settingCompactChat) settingCompactChat.checked = Boolean(appSettings.compactChatMode);

    if (settingEchoCancel) settingEchoCancel.checked = Boolean(appSettings.echoCancellation);
    if (settingNoiseSuppression) settingNoiseSuppression.checked = Boolean(appSettings.noiseSuppression);
    if (settingMuteOnJoin) settingMuteOnJoin.checked = Boolean(appSettings.muteMicOnJoin);

    if (settingReducedMotion) settingReducedMotion.checked = Boolean(appSettings.reducedMotion);
    const sizeIdx = appSettings.textSize === "small" ? "0" : appSettings.textSize === "large" ? "2" : "1";
    const sizeTitle = sizeIdx === "0" ? "Small" : sizeIdx === "2" ? "Large" : "Default";
    if (settingTextSize) settingTextSize.value = sizeIdx;
    if (settingTextSizeLabel) settingTextSizeLabel.textContent = sizeTitle;
    if (settingHighContrast) settingHighContrast.checked = Boolean(appSettings.highContrastText);

    if (settingLanguage) settingLanguage.value = appSettings.language || "en";
    if (setting24hClock) setting24hClock.checked = Boolean(appSettings.use24hClock);

    syncChatSettingsControls();
  }

  function saveChatSettings() {
    try {
      localStorage.setItem(CHAT_SETTINGS_STORAGE_KEY, JSON.stringify(chatSettings));
    } catch (_) {}
  }

  function syncChatSettingsControls() {
    const wp = chatSettings.defaultWallpaper || DEFAULT_CHAT_SETTINGS.defaultWallpaper;
    chatSettingWallpaperPresets?.querySelectorAll(".cs-wallpaper-swatch").forEach((sw) => {
      sw.classList.toggle(
        "is-active",
        wp.type === "preset" && sw.dataset.chatWallpaper === wp.value
      );
    });
    if (chatSettingWallpaperUrlInput) {
      chatSettingWallpaperUrlInput.value =
        wp.type === "url" && !String(wp.value || "").startsWith("data:") ? wp.value : "";
    }
    chatSettingTextSize?.querySelectorAll(".cs-seg-btn").forEach((btn) => {
      const active = btn.dataset.chatSize === (chatSettings.textSize || "default");
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    if (chatSettingEnterSend) chatSettingEnterSend.checked = Boolean(chatSettings.enterToSend);
    if (chatSettingLargeEmoji) chatSettingLargeEmoji.checked = Boolean(chatSettings.largeEmojiOnly);
    if (chatSettingDmSound) chatSettingDmSound.checked = Boolean(chatSettings.dmNotificationSounds);
  }

  let isSection7Initialized = false;

  function applyChatPreferences() {
    const sizeKey =
      chatSettings.textSize === "small" || chatSettings.textSize === "large"
        ? chatSettings.textSize
        : "default";
    if (sectionSocial) {
      sectionSocial.dataset.dmTextSize = sizeKey;
    }
    syncChatSettingsControls();
    if (isSection7Initialized) {
      if (typeof applyDmChatWallpaper === "function") {
        applyDmChatWallpaper(activeDmFriendId);
      }
      if (typeof refreshRenderedDmEmojiBubbles === "function") {
        refreshRenderedDmEmojiBubbles();
      }
    }
  }

  function applyLivePreferences() {
    const isRetro = appSettings.theme === "retro";
    document.documentElement.classList.toggle("theme-retro", isRetro);
    document.body.classList.toggle("theme-retro", isRetro);
    document.body.classList.remove("is-light-default-bg");
    if (isRetro) {
      document.body.classList.remove("has-custom-room-theme");
    } else if (isSection7Initialized && typeof applyStudyThemeAndBadges === "function") {
      applyStudyThemeAndBadges();
    }
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute("content", isRetro ? "#008081" : "#10162f");
    }

    const blurPx = Math.min(36, Math.max(12, Number(appSettings.glassBlurPx) || 28));
    document.documentElement.style.setProperty("--glass-blur", `${blurPx}px`);
    document.body.classList.toggle("compact-chat", Boolean(appSettings.compactChatMode));
    document.body.classList.toggle("reduced-motion", Boolean(appSettings.reducedMotion));
    document.body.classList.toggle("high-contrast-text", Boolean(appSettings.highContrastText));
    document.body.classList.toggle("unread-badges-disabled", !appSettings.unreadBadgeEnabled);
    document.body.dataset.textSize = appSettings.textSize || "default";
    document.documentElement.lang = appSettings.language || "en";

    syncSettingsControls();
    applyChatPreferences();
    updateNotificationBadges();
    refreshChatTimestamps();
    renderSpotifyPresenceIndicators();
    emitSpotifyStatusToRoom();
  }

  function switchSettingsTab(tabKey) {
    const key = SETTINGS_TAB_TITLES[tabKey] ? tabKey : "account";
    activeSettingsTab = key;
    settingsNavItems.forEach((btn) => {
      const active = btn.dataset.tab === key;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    settingsTabPanels.forEach((panel) => {
      panel.classList.toggle("active", panel.dataset.panel === key);
    });
    if (settingsActiveTitle) {
      settingsActiveTitle.textContent = SETTINGS_TAB_TITLES[key];
    }
    if (settingsBodyScroll) {
      settingsBodyScroll.scrollTop = 0;
    }
    if (key === "account") {
      populateAccountInfoTab();
      loadBlockedUsersForUserAccount();
    } else if (key === "voice") {
      populateMediaDevices();
    } else if (key === "connections") {
      renderSpotifyAccountCard();
      renderConnectionsWebsiteRow();
    }
    saveViewState();
  }

  function filterSettingsSidebar(rawQuery) {
    const q = String(rawQuery || "").trim().toLowerCase();
    let visibleCount = 0;
    let visibleExperienceCount = 0;
    let connectionsVisible = false;

    settingsNavItems.forEach((btn) => {
      const label = (btn.textContent || "").toLowerCase();
      const keywords = (btn.dataset.keywords || "").toLowerCase();
      const matched = !q || label.includes(q) || keywords.includes(q);
      btn.style.display = matched ? "flex" : "none";
      if (matched) {
        visibleCount++;
        if (btn.dataset.group === "experience") visibleExperienceCount++;
        if (btn.dataset.tab === "connections") connectionsVisible = true;
      }
    });

    settingsNavCategories.forEach((cat) => {
      if (cat.dataset.category === "experience") {
        cat.style.display = visibleExperienceCount > 0 ? "block" : "none";
      }
    });

    settingsNavDividers.forEach((div) => {
      if (div.dataset.divider === "connections") {
        div.style.display = connectionsVisible && visibleCount > 1 ? "block" : "none";
      }
    });

    if (settingsSearchEmpty) {
      settingsSearchEmpty.style.display = visibleCount === 0 ? "block" : "none";
    }
  }

  applyLivePreferences();

  closeSettingsBtn?.addEventListener("click", dismissSettingsModal);
  settingsSidebarCloseBtn?.addEventListener("click", dismissSettingsModal);
  settingsBackBtn?.addEventListener("click", () => {
    settingsModalShell?.classList.remove("is-detail-open");
    settingsSidebarCloseBtn?.focus();
    saveViewState();
  });
  settingsModal?.addEventListener("click", (e) => {
    if (e.target === settingsModal) dismissSettingsModal();
  });

  settingsNavItems.forEach((btn) => {
    btn.addEventListener("click", () => {
      switchSettingsTab(btn.dataset.tab);
      if (window.matchMedia("(max-width: 600px)").matches) {
        settingsModalShell?.classList.add("is-detail-open");
        closeSettingsBtn?.focus();
      }
      saveViewState();
    });
  });

  settingsSearchInput?.addEventListener("input", () => {
    filterSettingsSidebar(settingsSearchInput.value);
  });

  settingsEditProfileBtn?.addEventListener("click", () => {
    navigateTo("/account");
  });

  settingsWebsiteAddBtn?.addEventListener("click", () => {
    const links = getClientSocialLinks(currentUser);
    if (links.length >= MAX_SOCIAL_LINKS) return;
    openSocialLinkForm(null);
  });

  settingsWebsiteCancelBtn?.addEventListener("click", () => {
    if (socialLinkSaving) return;
    closeSocialLinkForm();
  });

  settingsWebsiteUrlInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !socialLinkSaving) {
      e.preventDefault();
      e.stopPropagation();
      closeSocialLinkForm();
    }
  });

  settingsWebsiteForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentUser || socialLinkSaving) return;

    const checked = normalizeClientSocialUrl(settingsWebsiteUrlInput?.value || "");
    if (!checked.ok) {
      setSocialLinkError(checked.error);
      settingsWebsiteUrlInput?.focus();
      return;
    }

    const targetId = editingSocialLinkId;
    const endpoint = targetId
      ? `/api/user/links/${encodeURIComponent(targetId)}`
      : "/api/user/links";
    const method = targetId ? "PUT" : "POST";

    setSocialLinkError("");
    setSocialLinkSavingState(true);
    try {
      const res = await fetch(endpoint, {
        method,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: checked.url }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSocialLinkError(data.error || "Could not save link.");
        return;
      }
      applyUpdatedSocialUser(data);
      closeSocialLinkForm();
    } catch (_) {
      setSocialLinkError("Server unreachable. Please try again.");
    } finally {
      setSocialLinkSavingState(false);
    }
  });

  settingShowOnline?.addEventListener("change", () => {
    appSettings.showOnlineStatus = settingShowOnline.checked;
    saveAppSettings();
    applyLivePreferences();
  });
  settingAllowInvites?.addEventListener("change", () => {
    appSettings.allowRoomInvites = settingAllowInvites.checked;
    saveAppSettings();
  });
  settingShareListening?.addEventListener("change", () => {
    appSettings.shareListeningActivity = settingShareListening.checked;
    saveAppSettings();
    applyLivePreferences();
  });
  settingShowActivity?.addEventListener("change", async () => {
    if (!currentUser) return;
    const nextVal = Boolean(settingShowActivity.checked);
    const prevVal = currentUser?.privacy?.showActivity !== false;
    currentUser = {
      ...currentUser,
      privacy: { ...(currentUser.privacy || {}), showActivity: nextVal },
    };
    localStorage.setItem("jamming_user", JSON.stringify(currentUser));
    try {
      const result = await savePartialProfileToBackend({ privacy: { showActivity: nextVal } });
      if (!result.ok || !result.user) {
        currentUser = {
          ...currentUser,
          privacy: { ...(currentUser.privacy || {}), showActivity: prevVal },
        };
        settingShowActivity.checked = prevVal;
        localStorage.setItem("jamming_user", JSON.stringify(currentUser));
        showGlobalToast(result.error || "Could not update activity privacy setting.", 3500);
        return;
      }
      currentUser = { ...currentUser, ...result.user };
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      if (profileViewModal?.classList.contains("active") && !profileViewTargetUser) {
        populateProfileViewModal();
      }
    } catch (_) {
      currentUser = {
        ...currentUser,
        privacy: { ...(currentUser.privacy || {}), showActivity: prevVal },
      };
      settingShowActivity.checked = prevVal;
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      showGlobalToast("Server unreachable. Please try again.", 3500);
    }
  });

  let clearCacheTimer = null;
  clearLocalCacheBtn?.addEventListener("click", () => {
    localStorage.removeItem(SETTINGS_STORAGE_KEY);
    localStorage.removeItem("jamming_bg_index");
    appSettings = { ...DEFAULT_SETTINGS };
    applyLivePreferences();
    if (clearCacheStatus) {
      clearCacheStatus.textContent = "Cache cleared!";
      clearTimeout(clearCacheTimer);
      clearCacheTimer = setTimeout(() => {
        clearCacheStatus.textContent = "";
      }, 2400);
    }
  });

  settingMsgSound?.addEventListener("change", () => {
    appSettings.newMessageSound = settingMsgSound.checked;
    saveAppSettings();
  });
  settingCallSound?.addEventListener("change", () => {
    appSettings.incomingCallSound = settingCallSound.checked;
    saveAppSettings();
  });
  settingMuteSounds?.addEventListener("change", () => {
    appSettings.muteAllSounds = settingMuteSounds.checked;
    saveAppSettings();
  });
  settingUnreadBadge?.addEventListener("change", () => {
    appSettings.unreadBadgeEnabled = settingUnreadBadge.checked;
    saveAppSettings();
    applyLivePreferences();
  });
  settingEmailNotifs?.addEventListener("change", () => {
    appSettings.emailNotifications = settingEmailNotifs.checked;
    saveAppSettings();
  });

  previewMsgSoundBtn?.addEventListener("click", () => playNotificationSound("message", true));
  previewCallSoundBtn?.addEventListener("click", () => playNotificationSound("call", true));

  settingThemeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTheme = btn.dataset.theme === "retro" ? "retro" : "default";
      if (appSettings.theme === nextTheme) return;
      appSettings.theme = nextTheme;
      saveAppSettings();
      applyLivePreferences();
    });
  });
  settingsUploadBgBtn?.addEventListener("click", () => {
    settingsBgFileInput?.click();
  });
  settingsBgFileInput?.addEventListener("change", () => {
    const file = settingsBgFileInput.files?.[0];
    settingsBgFileInput.value = "";
    if (!file || !file.type?.startsWith("image/")) {
      if (file) showGlobalToast("Please select a valid image file.");
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      if (!raw) return;
      const finalUrl = raw.length > 1500000 ? await resizeAppWallpaperDataUrl(raw) : raw;
      applyCustomBackgroundDataUrl(finalUrl, { persist: true });
    };
    reader.onerror = () => showGlobalToast("Could not read image file.");
    reader.readAsDataURL(file);
  });
  settingsChangeBgBtn?.addEventListener("click", () => {
    applyRandomBackground(true);
  });
  settingBlurSlider?.addEventListener("input", () => {
    appSettings.glassBlurPx = Number(settingBlurSlider.value) || 28;
    saveAppSettings();
    applyLivePreferences();
  });
  settingCompactChat?.addEventListener("change", () => {
    appSettings.compactChatMode = settingCompactChat.checked;
    saveAppSettings();
    applyLivePreferences();
  });

  settingMicSelect?.addEventListener("change", () => {
    appSettings.micDeviceId = settingMicSelect.value || "";
    saveAppSettings();
  });
  settingCamSelect?.addEventListener("change", () => {
    appSettings.camDeviceId = settingCamSelect.value || "";
    saveAppSettings();
  });
  settingEchoCancel?.addEventListener("change", () => {
    appSettings.echoCancellation = settingEchoCancel.checked;
    saveAppSettings();
  });
  settingNoiseSuppression?.addEventListener("change", () => {
    appSettings.noiseSuppression = settingNoiseSuppression.checked;
    saveAppSettings();
  });
  settingMuteOnJoin?.addEventListener("change", () => {
    appSettings.muteMicOnJoin = settingMuteOnJoin.checked;
    saveAppSettings();
  });

  let perksTimer = null;
  explorePerksBtn?.addEventListener("click", () => {
    if (!premiumPerksStatus) return;
    premiumPerksStatus.textContent = "Jamming Pro invites open soon!";
    clearTimeout(perksTimer);
    perksTimer = setTimeout(() => {
      premiumPerksStatus.textContent = "";
    }, 3000);
  });

  settingReducedMotion?.addEventListener("change", () => {
    appSettings.reducedMotion = settingReducedMotion.checked;
    saveAppSettings();
    applyLivePreferences();
  });
  settingTextSize?.addEventListener("input", () => {
    const val = String(settingTextSize.value);
    appSettings.textSize = val === "0" ? "small" : val === "2" ? "large" : "default";
    saveAppSettings();
    applyLivePreferences();
  });
  settingHighContrast?.addEventListener("change", () => {
    appSettings.highContrastText = settingHighContrast.checked;
    saveAppSettings();
    applyLivePreferences();
  });

  settingLanguage?.addEventListener("change", () => {
    appSettings.language = settingLanguage.value || "en";
    saveAppSettings();
    applyLivePreferences();
  });
  setting24hClock?.addEventListener("change", () => {
    appSettings.use24hClock = setting24hClock.checked;
    saveAppSettings();
    applyLivePreferences();
  });

  chatSettingWallpaperPresets?.querySelectorAll(".cs-wallpaper-swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      const preset = sw.dataset.chatWallpaper || "midnight-navy";
      chatSettings.defaultWallpaper = { type: "preset", value: preset };
      saveChatSettings();
      applyChatPreferences();
    });
  });

  chatSettingWallpaperUrlForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = chatSettingWallpaperUrlInput?.value.trim() || "";
    const safe = sanitizeSafeUrl(raw);
    if (!safe) {
      showGlobalToast("Please enter a valid http/https image URL.");
      return;
    }
    chatSettings.defaultWallpaper = { type: "url", value: safe };
    saveChatSettings();
    applyChatPreferences();
  });

  chatSettingWallpaperUploadBtn?.addEventListener("click", () => {
    chatSettingWallpaperFileInput?.click();
  });

  chatSettingWallpaperFileInput?.addEventListener("change", () => {
    const file = chatSettingWallpaperFileInput.files?.[0];
    chatSettingWallpaperFileInput.value = "";
    if (!file || !file.type?.startsWith("image/")) {
      if (file) showGlobalToast("Please select a valid image file.");
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      if (!raw) return;
      const optimized = raw.length > 250000 ? await resizeDmImageDataUrl(raw, 1280) : raw;
      chatSettings.defaultWallpaper = { type: "url", value: optimized };
      saveChatSettings();
      applyChatPreferences();
    };
    reader.readAsDataURL(file);
  });

  chatSettingWallpaperResetBtn?.addEventListener("click", () => {
    chatSettings.defaultWallpaper = { ...DEFAULT_CHAT_SETTINGS.defaultWallpaper };
    saveChatSettings();
    applyChatPreferences();
  });

  chatSettingTextSize?.querySelectorAll(".cs-seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.chatSize;
      chatSettings.textSize = next === "small" || next === "large" ? next : "default";
      saveChatSettings();
      applyChatPreferences();
    });
  });

  chatSettingEnterSend?.addEventListener("change", () => {
    chatSettings.enterToSend = Boolean(chatSettingEnterSend.checked);
    saveChatSettings();
  });

  chatSettingLargeEmoji?.addEventListener("change", () => {
    chatSettings.largeEmojiOnly = Boolean(chatSettingLargeEmoji.checked);
    saveChatSettings();
    applyChatPreferences();
  });

  chatSettingDmSound?.addEventListener("change", () => {
    chatSettings.dmNotificationSounds = Boolean(chatSettingDmSound.checked);
    saveChatSettings();
  });

  document.querySelectorAll(".notif-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      if (e.target.closest(".notif-popup")) return;
      setRoomMobileMenuOpen(false);
      setRoomUsersPopoverOpen(false);
      roomChatHasUnread = false;
      (Array.isArray(currentUser?.friendRequests) ? currentUser.friendRequests : []).forEach(
        (req) => {
          if (req?.fromUserId) seenFriendRequestIds.add(req.fromUserId);
        }
      );
      updateNotificationBadges();
      syncNotifPopupOpenClass();
    });
  });

  document.addEventListener("click", () => {
    // Runs after notification.js closes .notif-popup on outside click
    setTimeout(syncNotifPopupOpenClass, 0);
  });

  function detectDeviceLabel() {
    const ua = navigator.userAgent || "";
    const browser = /Edg\//.test(ua)
      ? "Microsoft Edge"
      : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
      ? "Chrome"
      : /Safari\//.test(ua)
      ? "Safari"
      : "Web Browser";
    const os = /Windows/.test(ua)
      ? "Windows"
      : /Mac OS X|Macintosh/.test(ua)
      ? "macOS"
      : /Linux/.test(ua)
      ? "Linux"
      : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad/.test(ua)
      ? "iOS"
      : "Desktop";
    return `${browser} on ${os}`;
  }

  function openUaMiniModal(mode) {
    if (!currentUser) return;
    uaMiniMode = mode;
    if (uaMiniError) uaMiniError.textContent = "";
    if (uaMiniSingleField) uaMiniSingleField.style.display = "none";
    if (uaMiniPasswordFields) uaMiniPasswordFields.style.display = "none";
    if (uaMiniMfaView) uaMiniMfaView.style.display = "none";
    if (uaMiniDevicesView) uaMiniDevicesView.style.display = "none";
    if (uaMiniCancelBtn) uaMiniCancelBtn.style.display = "inline-flex";
    if (uaMiniSaveBtn) {
      uaMiniSaveBtn.disabled = false;
      uaMiniSaveBtn.textContent = "Save";
    }

    if (mode === "username") {
      if (uaMiniTitle) uaMiniTitle.textContent = "Change Username";
      if (uaMiniSubtitle) uaMiniSubtitle.textContent = "Enter a new username handle for your profile.";
      if (uaMiniLabel) uaMiniLabel.textContent = "Username";
      if (uaMiniInput) {
        uaMiniInput.type = "text";
        uaMiniInput.maxLength = 32;
        uaMiniInput.placeholder = "@devii";
        uaMiniInput.value = currentUser.username || "";
      }
      if (uaMiniSingleField) uaMiniSingleField.style.display = "flex";
    } else if (mode === "email") {
      if (uaMiniTitle) uaMiniTitle.textContent = "Edit Email Address";
      if (uaMiniSubtitle) uaMiniSubtitle.textContent = "Update the email address linked to your Jamming account.";
      if (uaMiniLabel) uaMiniLabel.textContent = "Email Address";
      if (uaMiniInput) {
        uaMiniInput.type = "email";
        uaMiniInput.maxLength = 120;
        uaMiniInput.placeholder = "you@example.com";
        uaMiniInput.value = currentUser.email || "";
      }
      if (uaMiniSingleField) uaMiniSingleField.style.display = "flex";
    } else if (mode === "phone") {
      if (uaMiniTitle) uaMiniTitle.textContent = "Edit Phone Number";
      if (uaMiniSubtitle) uaMiniSubtitle.textContent = "Add or update the phone number tied to your account.";
      if (uaMiniLabel) uaMiniLabel.textContent = "Phone Number";
      if (uaMiniInput) {
        uaMiniInput.type = "tel";
        uaMiniInput.maxLength = 32;
        uaMiniInput.placeholder = "+1 555 010 7678";
        uaMiniInput.value = currentUser.phone || "";
      }
      if (uaMiniSingleField) uaMiniSingleField.style.display = "flex";
    } else if (mode === "website") {
      if (uaMiniTitle) uaMiniTitle.textContent = "Website / Social Link";
      if (uaMiniSubtitle) uaMiniSubtitle.textContent = "Shown on your Connections tab and read-only profile card.";
      if (uaMiniLabel) uaMiniLabel.textContent = "Website URL";
      if (uaMiniInput) {
        uaMiniInput.type = "url";
        uaMiniInput.maxLength = 200;
        uaMiniInput.placeholder = "https://...";
        uaMiniInput.value = currentUser.website || "";
      }
      if (uaMiniSingleField) uaMiniSingleField.style.display = "flex";
    } else if (mode === "password") {
      if (uaMiniTitle) uaMiniTitle.textContent = "Change Password";
      if (uaMiniSubtitle) uaMiniSubtitle.textContent = "Choose a strong password of at least 4 characters.";
      if (uaCurrPassWrap) {
        uaCurrPassWrap.style.display = currentUser.hasPassword === false ? "none" : "flex";
      }
      if (uaCurrPassword) uaCurrPassword.value = "";
      if (uaNewPassword) uaNewPassword.value = "";
      if (uaConfirmPassword) uaConfirmPassword.value = "";
      if (uaMiniPasswordFields) uaMiniPasswordFields.style.display = "flex";
    } else if (mode === "mfa") {
      const mfaOn = Boolean(currentUser.mfaEnabled);
      if (uaMiniTitle) uaMiniTitle.textContent = "Multi-Factor Authentication";
      if (uaMiniSubtitle) uaMiniSubtitle.textContent = "Manage extra verification protection for your account.";
      if (uaMiniMfaBadge) {
        uaMiniMfaBadge.textContent = mfaOn ? "Enabled" : "Disabled";
        uaMiniMfaBadge.classList.toggle("is-enabled", mfaOn);
      }
      if (uaMiniMfaView) uaMiniMfaView.style.display = "flex";
      if (uaMiniSaveBtn) uaMiniSaveBtn.textContent = mfaOn ? "Disable MFA" : "Enable MFA";
    } else if (mode === "devices") {
      if (uaMiniTitle) uaMiniTitle.textContent = "Logged-in Devices";
      if (uaMiniSubtitle) uaMiniSubtitle.textContent = "Current active sessions for your Jamming account (1 device).";
      if (uaDeviceName) uaDeviceName.textContent = detectDeviceLabel();
      if (uaDeviceMeta) {
        const via = currentUser.provider ? currentUser.provider.toUpperCase() : "LOCAL";
        uaDeviceMeta.textContent = `Signed in via ${via} • Active now`;
      }
      if (uaMiniDevicesView) uaMiniDevicesView.style.display = "flex";
      if (uaMiniCancelBtn) uaMiniCancelBtn.style.display = "none";
      if (uaMiniSaveBtn) uaMiniSaveBtn.textContent = "Done";
    }

    uaMiniModal?.classList.add("active");
    uaMiniModal?.setAttribute("aria-hidden", "false");
    setTimeout(() => {
      if (mode === "password") {
        if (uaCurrPassWrap?.style.display !== "none") uaCurrPassword?.focus();
        else uaNewPassword?.focus();
      } else if (mode === "username" || mode === "email" || mode === "phone" || mode === "website") {
        uaMiniInput?.focus();
      } else {
        closeUaMiniBtn?.focus();
      }
    }, 40);
  }

  async function savePartialProfileToBackend(fields) {
    const res = await fetch("/api/auth/profile", {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: currentUser.userId, ...fields }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.user) {
      return { ok: true, user: { ...currentUser, ...data.user } };
    }
    if (res.status === 404) {
      return { ok: true, user: { ...currentUser, ...fields } };
    }
    return { ok: false, error: data.error || "Could not update account." };
  }

  uaToggleEmailBtn?.addEventListener("click", () => {
    uaEmailRevealed = !uaEmailRevealed;
    populateAccountInfoTab();
  });
  uaTogglePhoneBtn?.addEventListener("click", () => {
    uaPhoneRevealed = !uaPhoneRevealed;
    populateAccountInfoTab();
  });

  uaEditUsernameBtn?.addEventListener("click", () => openUaMiniModal("username"));
  uaEditEmailBtn?.addEventListener("click", () => openUaMiniModal("email"));
  uaEditPhoneBtn?.addEventListener("click", () => openUaMiniModal("phone"));
  uaEditPasswordBtn?.addEventListener("click", () => openUaMiniModal("password"));

  const bindRowActivation = (el, mode) => {
    if (!el) return;
    el.addEventListener("click", () => openUaMiniModal(mode));
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openUaMiniModal(mode);
      }
    });
  };
  bindRowActivation(uaMfaRow, "mfa");
  bindRowActivation(uaDevicesRow, "devices");

  closeUaMiniBtn?.addEventListener("click", closeUaMiniModal);
  uaMiniCancelBtn?.addEventListener("click", closeUaMiniModal);
  uaMiniModal?.addEventListener("click", (e) => {
    if (e.target === uaMiniModal) closeUaMiniModal();
  });

  uaMiniForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentUser) return;
    if (uaMiniError) uaMiniError.textContent = "";

    if (uaMiniMode === "devices") {
      closeUaMiniModal();
      return;
    }

    if (uaMiniSaveBtn) uaMiniSaveBtn.disabled = true;
    try {
      if (uaMiniMode === "password") {
        const currentPassword = uaCurrPassword?.value || "";
        const newPassword = uaNewPassword?.value || "";
        const confirmPassword = uaConfirmPassword?.value || "";
        if (currentUser.hasPassword !== false && !currentPassword) {
          if (uaMiniError) uaMiniError.textContent = "Please enter your current password.";
          uaCurrPassword?.focus();
          return;
        }
        if (newPassword.length < 4) {
          if (uaMiniError) uaMiniError.textContent = "New password must be at least 4 characters.";
          uaNewPassword?.focus();
          return;
        }
        if (newPassword !== confirmPassword) {
          if (uaMiniError) uaMiniError.textContent = "New passwords do not match.";
          uaConfirmPassword?.focus();
          return;
        }
        const { res, data } = await withAppLoader("UPDATING ACCOUNT...", async () => {
          const response = await fetch("/api/auth/password", {
            method: "PUT",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              userId: currentUser.userId,
              currentPassword,
              newPassword,
            }),
          });
          const payload = await response.json().catch(() => ({}));
          return { res: response, data: payload };
        });
        if (!res.ok) {
          if (uaMiniError) uaMiniError.textContent = data.error || "Could not update password.";
          return;
        }
        if (data.user) {
          currentUser = { ...currentUser, ...data.user };
          localStorage.setItem("jamming_user", JSON.stringify(currentUser));
        }
        closeUaMiniModal();
        return;
      }

      let patch = null;
      if (uaMiniMode === "username") {
        patch = {
          username: (uaMiniInput?.value || "").trim().replace(/^@+/, "").replace(/\s+/g, "").slice(0, 32),
        };
      } else if (uaMiniMode === "email") {
        patch = { email: (uaMiniInput?.value || "").trim().toLowerCase() };
      } else if (uaMiniMode === "phone") {
        patch = { phone: (uaMiniInput?.value || "").trim().replace(/\s+/g, "").slice(0, 32) };
      } else if (uaMiniMode === "website") {
        const rawSite = (uaMiniInput?.value || "").trim();
        let normalized = "";
        if (rawSite) {
          const candidate = /^https?:\/\//i.test(rawSite) ? rawSite : `https://${rawSite}`;
          if (!parseSafeHttpUrl(candidate)) {
            if (uaMiniError) uaMiniError.textContent = "Please enter a valid http/https website URL.";
            uaMiniInput?.focus();
            return;
          }
          normalized = candidate;
        }
        patch = { website: normalized };
      } else if (uaMiniMode === "mfa") {
        patch = { mfaEnabled: !Boolean(currentUser.mfaEnabled) };
      }

      if (!patch) return;
      const result = await withAppLoader("UPDATING ACCOUNT...", () => savePartialProfileToBackend(patch));
      if (!result.ok) {
        if (uaMiniError) uaMiniError.textContent = result.error;
        return;
      }

      currentUser = result.user;
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      updateProfileUI();
      populateAccountInfoTab();
      renderConnectionsWebsiteRow();
      if (profileViewModal?.classList.contains("active")) {
        populateProfileViewModal();
      }
      closeUaMiniModal();
    } catch (_) {
      if (uaMiniError) uaMiniError.textContent = "Server unreachable. Please try again.";
    } finally {
      if (uaMiniSaveBtn) uaMiniSaveBtn.disabled = false;
    }
  });

  // Inline Click-to-Edit & Presence Picker Handlers inside #profile-view-modal
  const triggerAvatarPickerInEditMode = (e) => {
    if (!isProfileViewEditing) return;
    e.stopPropagation();
    closePresenceMenu();
    pvAvatarInput?.click();
  };

  profileViewAvatar?.addEventListener("click", triggerAvatarPickerInEditMode);
  pvAvatarOverlay?.addEventListener("click", triggerAvatarPickerInEditMode);
  pvAvatarOverlay?.addEventListener("keydown", (e) => {
    if (!isProfileViewEditing) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      pvAvatarInput?.click();
    }
  });

  pvAvatarInput?.addEventListener("change", () => {
    if (!isProfileViewEditing) return;
    const file = pvAvatarInput.files?.[0];
    if (!file) return;
    if (!file.type || !file.type.startsWith("image/")) {
      if (pvErrorMsg) pvErrorMsg.textContent = "Please choose a valid image file.";
      return;
    }
    if (pvErrorMsg) pvErrorMsg.textContent = "";
    const reader = new FileReader();
    reader.onload = async () => {
      const rawDataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!rawDataUrl) return;
      const resized = rawDataUrl.length > 60000 ? await resizeAvatarDataUrl(rawDataUrl) : rawDataUrl;
      pvDraft.profilePic = resized;
      populateProfileViewModal();
    };
    reader.readAsDataURL(file);
  });

  profileViewBannerImg?.addEventListener("error", () => {
    profileViewBannerImg.hidden = true;
    profileViewBanner?.classList.remove("has-custom-banner");
  });

  uaBannerPreviewImg?.addEventListener("error", () => {
    uaBannerPreviewImg.hidden = true;
    uaBannerPreview?.classList.remove("has-custom-banner");
    if (uaBannerEmptyLabel) uaBannerEmptyLabel.hidden = false;
  });

  pvBannerEditBtn?.addEventListener("click", (e) => {
    if (!isProfileViewEditing) return;
    e.stopPropagation();
    closePresenceMenu();
    pvBannerInput?.click();
  });

  pvBannerInput?.addEventListener("change", async () => {
    if (!isProfileViewEditing) {
      if (pvBannerInput) pvBannerInput.value = "";
      return;
    }
    const file = pvBannerInput.files?.[0];
    pvBannerInput.value = "";
    if (!file) return;
    if (pvErrorMsg) pvErrorMsg.textContent = "";
    const result = await processBannerFile(file);
    if (!result.ok) {
      if (pvErrorMsg) pvErrorMsg.textContent = result.error;
      return;
    }
    pvDraft.bannerUrl = result.dataUrl;
    populateProfileViewModal();
  });

  function setUaBannerError(message = "") {
    if (!uaBannerError) return;
    uaBannerError.textContent = message;
    uaBannerError.hidden = !message;
  }

  uaBannerUploadBtn?.addEventListener("click", () => {
    setUaBannerError("");
    uaBannerInput?.click();
  });

  uaBannerInput?.addEventListener("change", async () => {
    const file = uaBannerInput.files?.[0];
    uaBannerInput.value = "";
    if (!file || !currentUser) return;
    setUaBannerError("");
    const result = await processBannerFile(file);
    if (!result.ok) {
      setUaBannerError(result.error);
      return;
    }
    if (uaBannerUploadBtn) uaBannerUploadBtn.disabled = true;
    if (uaBannerRemoveBtn) uaBannerRemoveBtn.disabled = true;
    try {
      const saveRes = await savePartialProfileToBackend({ bannerUrl: result.dataUrl });
      if (!saveRes.ok) {
        setUaBannerError(saveRes.error || "Could not update profile banner.");
        return;
      }
      currentUser = { ...currentUser, ...saveRes.user };
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      renderSettingsBannerPreview();
      if (profileViewModal?.classList.contains("active") && !profileViewTargetUser) {
        pvOriginal.bannerUrl = (currentUser.bannerUrl || "").trim();
        pvDraft.bannerUrl = pvOriginal.bannerUrl;
        populateProfileViewModal();
      }
      showGlobalToast("Profile banner updated!");
    } catch (_) {
      setUaBannerError("Could not update profile banner.");
    } finally {
      if (uaBannerUploadBtn) uaBannerUploadBtn.disabled = false;
      if (uaBannerRemoveBtn) uaBannerRemoveBtn.disabled = false;
    }
  });

  uaBannerRemoveBtn?.addEventListener("click", async () => {
    if (!currentUser) return;
    setUaBannerError("");
    if (uaBannerUploadBtn) uaBannerUploadBtn.disabled = true;
    if (uaBannerRemoveBtn) uaBannerRemoveBtn.disabled = true;
    try {
      const saveRes = await savePartialProfileToBackend({ bannerUrl: "" });
      if (!saveRes.ok) {
        setUaBannerError(saveRes.error || "Could not remove profile banner.");
        return;
      }
      currentUser = { ...currentUser, ...saveRes.user, bannerUrl: "" };
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      renderSettingsBannerPreview();
      if (profileViewModal?.classList.contains("active") && !profileViewTargetUser) {
        pvOriginal.bannerUrl = "";
        pvDraft.bannerUrl = "";
        populateProfileViewModal();
      }
      showGlobalToast("Profile banner reset to default.");
    } catch (_) {
      setUaBannerError("Could not remove profile banner.");
    } finally {
      if (uaBannerUploadBtn) uaBannerUploadBtn.disabled = false;
      if (uaBannerRemoveBtn) uaBannerRemoveBtn.disabled = false;
    }
  });

  profileViewStatusDot?.addEventListener("click", (e) => {
    if (!isProfileViewEditing) return;
    e.stopPropagation();
    if (pvPresenceMenu?.hidden) {
      openPresenceMenu();
    } else {
      closePresenceMenu();
    }
  });

  document.addEventListener("click", (e) => {
    if (!pvPresenceMenu || pvPresenceMenu.hidden) return;
    const target = e.target;
    if (pvPresenceMenu.contains(target) || profileViewStatusDot?.contains(target)) {
      return;
    }
    closePresenceMenu();
  });

  let presenceSaveSeq = 0;
  let presenceSaveQueue = Promise.resolve();

  pvPresenceOptions.forEach((opt) => {
    opt.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!currentUser) return;
      const nextPresence = normalizePresenceKey(opt.dataset.presence);
      if (!VALID_PRESENCE_KEYS.has(nextPresence)) return;

      closePresenceMenu();
      const seq = ++presenceSaveSeq;
      currentUser = { ...currentUser, presence: nextPresence };
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      renderPresenceBadge(nextPresence, { editMode: isProfileViewEditing });

      presenceSaveQueue = presenceSaveQueue
        .catch(() => {})
        .then(async () => {
          try {
            const result = await savePartialProfileToBackend({ presence: nextPresence });
            if (seq !== presenceSaveSeq) return;
            if (result.ok && result.user) {
              currentUser = {
                ...currentUser,
                presence: normalizePresenceKey(result.user.presence || nextPresence),
                activity: result.user.activity ?? null,
              };
              localStorage.setItem("jamming_user", JSON.stringify(currentUser));
              renderPresenceBadge(getDisplayPresenceForUser(currentUser, { isSelf: true }), {
                editMode: isProfileViewEditing,
              });
              if (profileViewModal?.classList.contains("active") && !profileViewTargetUser) {
                populateProfileViewModal();
              }
            }
          } catch (_) {}
        });
    });
  });

  function bindProfileViewInlineField(triggerEl, textEl, inputEl, fieldKey, { isMultiline = false, pillEl = null } = {}) {
    if (!triggerEl || !textEl || !inputEl) return;

    const enterEditMode = (e) => {
      if (!isProfileViewEditing) return;
      if (e && typeof e.preventDefault === "function" && triggerEl.tagName === "A") {
        e.preventDefault();
      }
      if (e && e.target === inputEl) return;
      if (!inputEl.hidden) return;
      closePresenceMenu();
      exitAllProfileViewInlineEditors();
      populateProfileViewModal();
      inputEl.value = pvDraft[fieldKey] || "";
      textEl.hidden = true;
      inputEl.hidden = false;
      if (pillEl) pillEl.classList.add("is-editing-field");
      if (fieldKey === "bio" && pvBioCounter) {
        pvBioCounter.hidden = false;
        pvBioCounter.textContent = `${inputEl.value.length} / 160`;
        pvBioCounter.classList.toggle("near-limit", inputEl.value.length >= 140);
      }
      inputEl.focus();
      if (!isMultiline && typeof inputEl.select === "function") {
        inputEl.select();
      }
    };

    const exitEditMode = () => {
      if (inputEl.hidden) return;
      pvDraft[fieldKey] = inputEl.value;
      inputEl.hidden = true;
      textEl.hidden = false;
      if (pillEl) pillEl.classList.remove("is-editing-field");
      if (fieldKey === "bio" && pvBioCounter) pvBioCounter.hidden = true;
      populateProfileViewModal();
    };

    // Prevent another open input from blurring & shifting layout before click resolves here
    triggerEl.addEventListener("mousedown", (e) => {
      if (!isProfileViewEditing) return;
      if (e.target === inputEl) return;
      if (inputEl.hidden && hasActiveProfileViewInlineEditor()) {
        e.preventDefault();
      }
    });

    triggerEl.addEventListener("click", enterEditMode);
    triggerEl.addEventListener("keydown", (e) => {
      if (!isProfileViewEditing) return;
      if (e.key === "Enter" || e.key === " ") {
        if (document.activeElement === inputEl) return;
        e.preventDefault();
        enterEditMode(e);
      }
    });

    inputEl.addEventListener("input", () => {
      pvDraft[fieldKey] = inputEl.value;
      if (pvErrorMsg) pvErrorMsg.textContent = "";
      if (fieldKey === "bio" && pvBioCounter) {
        pvBioCounter.textContent = `${inputEl.value.length} / 160`;
        pvBioCounter.classList.toggle("near-limit", inputEl.value.length >= 140);
      }
      updateProfileViewSaveBar();
    });

    inputEl.addEventListener("keydown", (e) => {
      if (!isMultiline && e.key === "Enter") {
        e.preventDefault();
        inputEl.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        exitEditMode();
      }
    });

    inputEl.addEventListener("blur", exitEditMode);
  }

  bindProfileViewInlineField(profileViewDisplayName, profileViewDisplayName, pvNameInput, "fullName");
  bindProfileViewInlineField(profileViewStatusPill, profileViewStatusText, pvStatusInput, "status", {
    pillEl: profileViewStatusPill,
  });
  bindProfileViewInlineField(profileViewPronouns, profileViewPronouns, pvPronounsInput, "pronouns");
  bindProfileViewInlineField(profileViewCountry, profileViewCountry, pvCountryInput, "country");
  bindProfileViewInlineField(profileViewGenres, profileViewGenres, pvGenresInput, "favoriteGenre");
  bindProfileViewInlineField(profileViewBio, profileViewBio, pvBioInput, "bio", { isMultiline: true });

  // Prevent active inline input/textarea blur from shifting the Save/Cancel bar on mousedown
  [pvCancelBtn, pvSaveBtn].forEach((btn) => {
    btn?.addEventListener("mousedown", (e) => {
      e.preventDefault();
    });
  });

  pvCancelBtn?.addEventListener("click", () => {
    initProfileViewDraft();
    populateProfileViewModal();
  });

  pvSaveBtn?.addEventListener("click", async () => {
    if (!currentUser) return;
    exitAllProfileViewInlineEditors();
    if (pvErrorMsg) pvErrorMsg.textContent = "";

    const cleanName = pvDraft.fullName.trim();
    if (!cleanName) {
      if (pvErrorMsg) pvErrorMsg.textContent = "Display name cannot be empty.";
      profileViewDisplayName?.click();
      return;
    }

    const cleanFavoriteGenre = (pvDraft.favoriteGenre || "")
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean)
      .join(", ")
      .slice(0, 80);

    const payload = {
      userId: currentUser.userId,
      fullName: cleanName.slice(0, 60),
      status: (pvDraft.status || "").trim().slice(0, 40),
      pronouns: (pvDraft.pronouns || "").trim().slice(0, 40),
      country: (pvDraft.country || "").trim().slice(0, 80),
      favoriteGenre: cleanFavoriteGenre,
      bio: (pvDraft.bio || "").trim().slice(0, 160),
      profilePic: pvDraft.profilePic || "img/dev.jpg",
      bannerUrl: (pvDraft.bannerUrl || "").trim(),
    };

    pvSaveBtn.disabled = true;
    try {
      await withAppLoader("SAVING PROFILE...", async () => {
        await presenceSaveQueue.catch(() => {});
        const res = await fetch("/api/auth/profile", {
          method: "PUT",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));

        if (res.ok && data.user) {
          currentUser = { ...currentUser, ...data.user };
        } else if (res.status === 404) {
          currentUser = { ...currentUser, ...payload };
        } else {
          if (pvErrorMsg) pvErrorMsg.textContent = data.error || "Could not save profile.";
          return;
        }

        localStorage.setItem("jamming_user", JSON.stringify(currentUser));
        updateProfileUI();
        populateAccountInfoTab();
        renderConnectionsWebsiteRow();
        initProfileViewDraft();
        populateProfileViewModal();
      });
    } catch (_) {
      currentUser = { ...currentUser, ...payload };
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      updateProfileUI();
      populateAccountInfoTab();
      renderConnectionsWebsiteRow();
      initProfileViewDraft();
      populateProfileViewModal();
    } finally {
      pvSaveBtn.disabled = false;
    }
  });

  // =========================================================================
  // 2B. DELETE ACCOUNT CONFIRMATION & SPOTIFY NOW PLAYING
  // =========================================================================
  function isDeletePhraseValid() {
    return (deleteConfirmInput?.value || "").trim().toLowerCase() === "delete my account";
  }

  function setDeleteConfirmError(message) {
    if (!deleteConfirmError) return;
    deleteConfirmError.textContent = message || "";
    deleteConfirmError.classList.toggle("show", Boolean(message));
  }

  function openDeleteConfirmModal() {
    if (!currentUser) return;
    if (deleteConfirmInput) deleteConfirmInput.value = "";
    if (deleteConfirmSubmitBtn) {
      deleteConfirmSubmitBtn.disabled = true;
      deleteConfirmSubmitBtn.textContent = "Permanently Delete";
    }
    setDeleteConfirmError("");
    deleteConfirmModal?.classList.add("active");
    deleteConfirmModal?.setAttribute("aria-hidden", "false");
    setTimeout(() => deleteConfirmInput?.focus(), 40);
  }

  function closeDeleteConfirmModal() {
    deleteConfirmModal?.classList.remove("active");
    deleteConfirmModal?.setAttribute("aria-hidden", "true");
    if (deleteConfirmInput) deleteConfirmInput.value = "";
    if (deleteConfirmSubmitBtn) {
      deleteConfirmSubmitBtn.disabled = true;
      deleteConfirmSubmitBtn.textContent = "Permanently Delete";
    }
    setDeleteConfirmError("");
  }

  deleteAccountBtn?.addEventListener("click", openDeleteConfirmModal);
  closeDeleteConfirmBtn?.addEventListener("click", closeDeleteConfirmModal);
  deleteConfirmCancelBtn?.addEventListener("click", closeDeleteConfirmModal);
  deleteConfirmModal?.addEventListener("click", (e) => {
    if (e.target === deleteConfirmModal) closeDeleteConfirmModal();
  });

  deleteConfirmInput?.addEventListener("input", () => {
    setDeleteConfirmError("");
    if (deleteConfirmSubmitBtn) {
      deleteConfirmSubmitBtn.disabled = !isDeletePhraseValid();
    }
  });

  deleteConfirmInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && isDeletePhraseValid() && !deleteConfirmSubmitBtn?.disabled) {
      e.preventDefault();
      deleteConfirmSubmitBtn?.click();
    }
  });

  deleteConfirmSubmitBtn?.addEventListener("click", async () => {
    if (!currentUser || !isDeletePhraseValid()) return;
    setDeleteConfirmError("");
    deleteConfirmSubmitBtn.disabled = true;
    deleteConfirmSubmitBtn.textContent = "Deleting...";

    try {
      await withAppLoader("UPDATING ACCOUNT...", async () => {
        const res = await fetch("/api/account/delete", {
          method: "DELETE",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userId: currentUser.userId,
            email: currentUser.email || "",
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success) {
          setDeleteConfirmError(data?.error || "Could not delete account. Please try again.");
          deleteConfirmSubmitBtn.textContent = "Permanently Delete";
          deleteConfirmSubmitBtn.disabled = !isDeletePhraseValid();
          return;
        }

        stopSpotifyPolling();
        currentSpotifyTrack = null;
        partnerSpotifyTrack = null;
        spotifyErrorText = "";
        renderSpotifyPresenceIndicators();

        closeDeleteConfirmModal();
        closeSettingsModal();
        closeProfileViewModal();
        resetRoomView(true);
        resetSocialState();

        localStorage.clear();
        sessionStorage.clear();
        currentUser = null;
        resetMobileNavAvatar();
        pendingPostAuthRoute = null;
        createModal?.classList.remove("active");
        joinModal?.classList.remove("active");
        if (existingRoomsList) existingRoomsList.innerHTML = "";
        if (existingRoomsWrapper) existingRoomsWrapper.style.display = "none";
        authForms.login?.reset();
        authForms.register?.reset();
        returnToLoginView();
        loginSection?.classList.add("active");
        if (normalizeRoutePath(window.location.pathname) !== "/") {
          window.history.replaceState({}, "", "/");
        }
        updateMobileBottomNav();
      });
    } catch (_) {
      setDeleteConfirmError("Server unreachable. Please try again.");
      deleteConfirmSubmitBtn.textContent = "Permanently Delete";
      deleteConfirmSubmitBtn.disabled = !isDeletePhraseValid();
    }
  });

  function formatListeningLabel(track) {
    if (!track || !track.isPlaying || !track.title) return "";
    return track.artist
      ? `Listening to ${track.title} — ${track.artist}`
      : `Listening to ${track.title}`;
  }

  function setBadgeTrackText(el, labelText, displayMode = "inline-flex") {
    if (!el) return;
    if (!labelText) {
      el.classList.remove("active");
      el.style.display = "none";
      el.removeAttribute("title");
      const textSpan = el.querySelector("[data-listening-text]") || el.querySelector("span:last-child");
      if (textSpan) textSpan.textContent = "";
      else el.textContent = "";
      return;
    }

    el.hidden = false;
    el.classList.add("active");
    el.style.display = displayMode;
    el.setAttribute("title", labelText);

    const existingText = el.querySelector("[data-listening-text]");
    if (existingText) {
      existingText.textContent = labelText;
    } else {
      el.innerHTML = "";
      const dot = document.createElement("span");
      dot.className = "spotify-live-dot";
      dot.setAttribute("aria-hidden", "true");
      const txt = document.createElement("span");
      txt.dataset.listeningText = "1";
      txt.textContent = labelText;
      txt.style.overflow = "hidden";
      txt.style.textOverflow = "ellipsis";
      txt.style.whiteSpace = "nowrap";
      el.appendChild(dot);
      el.appendChild(txt);
    }
  }

  function setSpotifyError(message) {
    spotifyErrorText = message || "";
  }

  function getSpotifyDisplayOnProfile(userObj = currentUser) {
    return userObj?.spotify?.displayOnProfile !== false;
  }

  function getSpotifyDisplayAsStatus(userObj = currentUser) {
    return userObj?.spotify?.displayAsStatus !== false;
  }

  function renderSpotifyPresenceIndicators() {
    const myLabel =
      appSettings.shareListeningActivity &&
      getSpotifyDisplayAsStatus(currentUser) &&
      currentUser?.spotifyConnected
        ? formatListeningLabel(currentSpotifyTrack)
        : "";
    setBadgeTrackText(accountListeningPill, myLabel, "inline-flex");
    dropdownListeningBadges.forEach((badge) => setBadgeTrackText(badge, myLabel, "flex"));
    setBadgeTrackText(p1ListeningBadge, myLabel, "inline-flex");

    document.querySelectorAll(".logo").forEach((logoEl) => {
      if (myLabel) logoEl.setAttribute("title", myLabel);
      else logoEl.removeAttribute("title");
    });
    document.querySelectorAll(".user-display-avatar").forEach((img) => {
      if (myLabel) img.setAttribute("title", myLabel);
      else img.removeAttribute("title");
    });
    if (profileViewModal?.classList.contains("active") && !hasActiveProfileViewInlineEditor()) {
      populateProfileViewModal();
    }
    if (p1Avatar) {
      if (myLabel) p1Avatar.setAttribute("title", myLabel);
      else p1Avatar.removeAttribute("title");
    }

    const partnerLabel = partnerUserId ? formatListeningLabel(partnerSpotifyTrack) : "";
    setBadgeTrackText(p2ListeningBadge, partnerLabel, "inline-flex");
    if (p2Avatar) {
      if (partnerLabel) p2Avatar.setAttribute("title", partnerLabel);
      else p2Avatar.removeAttribute("title");
    }
  }

  function renderSpotifyAccountCard() {
    // Spotify card removed from Connections modal UI.
  }

  function emitSpotifyStatusToRoom() {
    if (!activeRoomCode || !currentUser?.userId) return;
    socket.emit("spotify-now-playing", {
      roomCode: activeRoomCode,
      userId: currentUser.userId,
      track:
        appSettings.shareListeningActivity &&
        getSpotifyDisplayAsStatus(currentUser) &&
        currentUser.spotifyConnected &&
        currentSpotifyTrack?.isPlaying
          ? currentSpotifyTrack
          : null,
    });
  }

  async function fetchSpotifyNowPlaying() {
    if (window.JammingNativeBridge?.isDesktopApp) {
      stopSpotifyPolling();
      return;
    }
    if (!currentUser?.userId || !currentUser?.spotifyConnected) {
      stopSpotifyPolling();
      if (currentSpotifyTrack) {
        currentSpotifyTrack = null;
        renderSpotifyPresenceIndicators();
        emitSpotifyStatusToRoom();
      }
      window.updateExternalNowPlaying?.({
        sourceId: "spotify-api",
        source: "spotify-api",
        clear: true,
      });
      return;
    }
    if (document.visibilityState !== "visible") return;
    if (
      typeof window.__jammingIsHigherDiSourcePlaying === "function" &&
      window.__jammingIsHigherDiSourcePlaying()
    ) {
      return;
    }
    try {
      const res = await fetch("/api/spotify/now-playing", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data) return;
      if (data.connected === false) {
        currentUser.spotifyConnected = false;
        currentSpotifyTrack = null;
        stopSpotifyPolling();
        window.updateExternalNowPlaying?.({
          sourceId: "spotify-api",
          source: "spotify-api",
          clear: true,
        });
        renderSpotifyPresenceIndicators();
        emitSpotifyStatusToRoom();
        return;
      }
      if (data.isPlaying && data.title) {
        currentSpotifyTrack = {
          isPlaying: true,
          title: String(data.title || ""),
          artist: String(data.artist || ""),
          albumArt: String(data.albumArt || ""),
          songUrl: String(data.songUrl || ""),
        };
        window.updateExternalNowPlaying?.({
          sourceId: "spotify-api",
          source: "spotify-api",
          title: currentSpotifyTrack.title,
          artist: currentSpotifyTrack.artist,
          cover: currentSpotifyTrack.albumArt,
          app: "Spotify",
          isPlaying: true,
          sentAt: Date.now(),
        });
      } else {
        currentSpotifyTrack = null;
        window.updateExternalNowPlaying?.({
          sourceId: "spotify-api",
          source: "spotify-api",
          clear: true,
        });
      }
      renderSpotifyPresenceIndicators();
      emitSpotifyStatusToRoom();
    } catch (_) {}
  }

  function stopSpotifyPolling() {
    clearInterval(spotifyPollTimer);
    spotifyPollTimer = null;
  }

  function startSpotifyPolling() {
    stopSpotifyPolling();
    if (window.JammingNativeBridge?.isDesktopApp) return;
    if (!currentUser?.userId || !currentUser?.spotifyConnected) return;
    fetchSpotifyNowPlaying();
    spotifyPollTimer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (!currentUser?.spotifyConnected || window.JammingNativeBridge?.isDesktopApp) {
        stopSpotifyPolling();
        return;
      }
      fetchSpotifyNowPlaying();
    }, 6000);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && currentUser?.spotifyConnected && !window.JammingNativeBridge?.isDesktopApp) {
      fetchSpotifyNowPlaying();
    }
  });

  (function cleanupSpotifyCallbackQuery() {
    const url = new URL(window.location.href);
    if (url.searchParams.has("spotify") || url.searchParams.has("spotify_error")) {
      url.searchParams.delete("spotify");
      url.searchParams.delete("spotify_error");
      const cleaned = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : "") + url.hash;
      window.history.replaceState({}, "", cleaned);
    }
    stopSpotifyPolling();
    openedSettingsFromSpotifyCallback = false;
  })();

  // =========================================================================
  // 2C. HELP & SUPPORT MODAL + THEATER SHORTCUT
  // =========================================================================
  function openHelpModal() {
    clearTimeout(helpFeedbackToastTimer);
    if (helpFeedbackToast) helpFeedbackToast.textContent = "";
    helpModal?.classList.add("active");
    helpModal?.setAttribute("aria-hidden", "false");
    setTimeout(() => closeHelpModalBtn?.focus(), 40);
  }

  function closeHelpModal() {
    helpModal?.classList.remove("active");
    helpModal?.setAttribute("aria-hidden", "true");
  }

  closeHelpModalBtn?.addEventListener("click", closeHelpModal);
  helpModal?.addEventListener("click", (e) => {
    if (e.target === helpModal) closeHelpModal();
  });

  helpFaqTriggers.forEach((btn) => {
    btn.addEventListener("click", () => {
      const expanded = btn.getAttribute("aria-expanded") === "true";
      const panel = btn.nextElementSibling;
      btn.setAttribute("aria-expanded", expanded ? "false" : "true");
      if (panel) panel.hidden = expanded;
    });
  });

  helpFeedbackForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const message = (helpFeedbackInput?.value || "").trim();
    if (!message) {
      if (helpFeedbackToast) helpFeedbackToast.textContent = "Please write a quick message first.";
      helpFeedbackInput?.focus();
      return;
    }
    try {
      const existing = JSON.parse(localStorage.getItem("jamming_feedback_log") || "[]");
      existing.push({
        message,
        userId: currentUser?.userId || "guest",
        createdAt: new Date().toISOString(),
      });
      localStorage.setItem("jamming_feedback_log", JSON.stringify(existing.slice(-20)));
    } catch (_) {}

    if (helpFeedbackInput) helpFeedbackInput.value = "";
    if (helpFeedbackToast) helpFeedbackToast.textContent = "Thanks! Feedback received.";
    clearTimeout(helpFeedbackToastTimer);
    helpFeedbackToastTimer = setTimeout(() => {
      if (helpFeedbackToast) helpFeedbackToast.textContent = "";
    }, 4000);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (deleteConfirmModal?.classList.contains("active")) {
        closeDeleteConfirmModal();
        return;
      }
      if (helpModal?.classList.contains("active")) {
        closeHelpModal();
        return;
      }
      if (uaMiniModal?.classList.contains("active")) {
        closeUaMiniModal();
        return;
      }
      if (settingsModal?.classList.contains("active")) {
        dismissSettingsModal();
        return;
      }
      if (profileViewModal?.classList.contains("active")) {
        if (pvPresenceMenu && !pvPresenceMenu.hidden) {
          closePresenceMenu();
          return;
        }
        if (hasActiveProfileViewInlineEditor()) {
          exitAllProfileViewInlineEditors();
          populateProfileViewModal();
          return;
        }
        dismissProfileViewModal();
        return;
      }
      if (roomSocialPopup && !roomSocialPopup.hidden) {
        closeRoomSocialPopup();
        return;
      }
      if (dmForwardModal && !dmForwardModal.hidden) {
        closeDmForwardModal();
        return;
      }
      if (dmWallpaperModal && !dmWallpaperModal.hidden) {
        closeDmWallpaperModal();
        return;
      }
      if (dmActionConfirmModal && !dmActionConfirmModal.hidden) {
        closeDmActionConfirmModal();
        return;
      }
      if (socialFriendProfileModal && !socialFriendProfileModal.hidden) {
        closeSocialFriendProfileModal();
        return;
      }
      if (suiMediaLightbox && !suiMediaLightbox.hidden) {
        closeSuiMediaLightbox();
        return;
      }
      if (suiMoreMenu && !suiMoreMenu.hidden) {
        closeSuiMoreMenu();
        return;
      }
      if (socialUserInfoModal && !socialUserInfoModal.hidden) {
        closeSocialUserInfoModal();
        return;
      }
      if (createModal?.classList.contains("active")) {
        createModal.classList.remove("active");
        return;
      }
      if (joinModal?.classList.contains("active")) {
        if (joinRoomsCodePanel?.classList.contains("is-open")) {
          setJoinCodePanelOpen(false, { resetValue: true });
          joinRoomsEnterCodeBtn?.focus();
          return;
        }
        closeJoinModal();
        return;
      }
      if (isRoomAppsOpen) {
        setRoomAppsOpen(false);
        return;
      }
      if (roomAppStageEl) {
        closeRoomAppStage();
        return;
      }
      if (isRoomUsersOpen) {
        setRoomUsersPopoverOpen(false);
        return;
      }
      if (isRoomMobileMenuOpen) {
        setRoomMobileMenuOpen(false);
        return;
      }
      if (document.querySelector(".notif-popup.show")) {
        closeOpenNotifPopups();
        return;
      }
      if (dmHeaderMoreMenu && !dmHeaderMoreMenu.hidden) {
        closeDmHeaderMoreMenu();
        return;
      }
      if ((dmAttachPopover && !dmAttachPopover.hidden) || (dmEmojiPopover && !dmEmojiPopover.hidden)) {
        closeDmPopovers();
        return;
      }
      if (window.__jammingHandleHubStudyEscape?.()) {
        return;
      }
      closeDmMessageMenus();
      return;
    }

    if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const target = e.target;
      const isEditableTarget =
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isEditableTarget) return;
      const anyModalOpen =
        loginSection?.classList.contains("active") ||
        profileViewModal?.classList.contains("active") ||
        settingsModal?.classList.contains("active") ||
        helpModal?.classList.contains("active") ||
        deleteConfirmModal?.classList.contains("active") ||
        uaMiniModal?.classList.contains("active") ||
        createModal?.classList.contains("active") ||
        joinModal?.classList.contains("active");
      if (anyModalOpen) return;
      if (section2 && getComputedStyle(section2).display !== "none") {
        e.preventDefault();
        if (isCinemaActive()) exitCinemaMode();
        else enterCinemaMode();
      }
    }
  });

  document.querySelectorAll(".logout-trigger").forEach((btn) => {
    btn.addEventListener("click", () => {
      stopSpotifyPolling();
      currentSpotifyTrack = null;
      partnerSpotifyTrack = null;
      spotifyErrorText = "";
      pendingPostAuthRoute = null;
      renderSpotifyPresenceIndicators();
      closeDeleteConfirmModal();
      closeHelpModal();
      closeSettingsModal();
      closeProfileViewModal();
      resetRoomView();
      resetSocialState();
      dmNotificationItems = [];
      roomChatHasUnread = false;
      seenFriendRequestIds.clear();
      uaBlockedUsers = [];
      renderBlockedUsersList();
      socket.emit("unregister-user");
      authSessionSeq += 1;
      proxySessionReadyPromise = null;
      fetch("/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => {});
      localStorage.removeItem("jamming_user");
      clearAllSavedViewState();
      currentUser = null;
      resetMobileNavAvatar();
      renderNotificationsPopup();
      createModal?.classList.remove("active");
      joinModal?.classList.remove("active");
      if (existingRoomsList) existingRoomsList.innerHTML = "";
      if (existingRoomsWrapper) existingRoomsWrapper.style.display = "none";
      loginSection?.classList.add("active");
      if (normalizeRoutePath(window.location.pathname) !== "/") {
        window.history.replaceState({}, "", "/");
      }
      updateMobileBottomNav();
    });
  });

  authTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      authTabs.forEach((t) => t.classList.remove("active"));
      Object.values(authForms).forEach((f) => f?.classList.remove("active"));
      forgotForm?.classList.remove("active");
      resetForgotFlow();
      tab.classList.add("active");
      authForms[tab.dataset.tab]?.classList.add("active");
      showAuthError("");
    });
  });

  openForgotBtn?.addEventListener("click", () => {
    authTabs.forEach((t) => t.classList.remove("active"));
    Object.values(authForms).forEach((f) => f?.classList.remove("active"));
    resetForgotFlow();
    showAuthError("");
    if (forgotIdentifierInput) {
      const loginVal = document.getElementById("login-identifier")?.value.trim() || "";
      forgotIdentifierInput.value = loginVal;
    }
    forgotForm?.classList.add("active");
    forgotIdentifierInput?.focus();
  });

  backToLoginBtn?.addEventListener("click", () => {
    returnToLoginView();
    document.getElementById("login-identifier")?.focus();
  });

  forgotForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    showAuthError("");
    const identifier = forgotIdentifierInput?.value.trim() || "";
    if (!identifier) {
      showAuthError("Email or phone number is required.");
      return;
    }

    if (forgotSubmitBtn) forgotSubmitBtn.disabled = true;
    try {
      if (forgotStep === 1) {
        await withAppLoader("SENDING RESET CODE...", async () => {
          const res = await fetch("/api/auth/forgot-password", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identifier }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) return showAuthError(data.error || "Could not send reset code.");

          forgotStep = 2;
          if (forgotStep2) forgotStep2.style.display = "flex";
          if (forgotCodeInput) forgotCodeInput.required = true;
          if (forgotNewPasswordInput) forgotNewPasswordInput.required = true;
          if (forgotSubmitBtn) forgotSubmitBtn.textContent = "Reset Password";
          showAuthSuccess(data.message || "A 6-digit reset code has been sent to your email.");
          forgotCodeInput?.focus();
        });
      } else {
        const code = forgotCodeInput?.value.trim() || "";
        const newPassword = forgotNewPasswordInput?.value || "";
        await withAppLoader("RESETTING PASSWORD...", async () => {
          const res = await fetch("/api/auth/reset-password", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identifier, code, newPassword }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) return showAuthError(data.error || "Could not reset password.");

          resetForgotFlow();
          forgotForm?.classList.remove("active");
          completeAuth(data.user || data);
        });
      }
    } catch (_) {
      showAuthError("Server unreachable. Check if backend is running.");
    } finally {
      if (forgotSubmitBtn) forgotSubmitBtn.disabled = false;
    }
  });

  document.querySelectorAll(".avatar-opt").forEach((img) => {
    img.addEventListener("click", () => {
      document.querySelectorAll(".avatar-opt").forEach((i) => i.classList.remove("selected"));
      img.classList.add("selected");
      selectedAvatar = img.dataset.avatar;
    });
  });

  authForms.login?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const identifier = document.getElementById("login-identifier").value.trim();
    const password = document.getElementById("login-password").value;

    try {
      await withAppLoader("SIGNING YOU IN...", async () => {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return showAuthError(data.error || "Sign in failed.");
        completeAuth(data.user || data);
      });
    } catch (_) {
      showAuthError("Server unreachable. Check if backend is running.");
    }
  });

  authForms.register?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fullName = document.getElementById("reg-name").value.trim();
    const identifier = document.getElementById("reg-identifier").value.trim();
    const password = document.getElementById("reg-password").value;

    try {
      await withAppLoader("CREATING ACCOUNT...", async () => {
        const res = await fetch("/api/auth/register", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fullName, identifier, password, profilePic: selectedAvatar }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return showAuthError(data.error || "Could not create account.");
        completeAuth(data.user || data);
      });
    } catch (_) {
      showAuthError("Server unreachable. Check if backend is running.");
    }
  });

  document.querySelectorAll(".social-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const provider = btn.dataset.provider;
      if (provider === "google" && window.JammingNativeBridge?.isAndroidApp) {
        window.location.href = `/api/auth/${provider}?platform=android`;
        return;
      }
      const w = 500;
      const h = 620;
      const left = window.screenX + (window.outerWidth - w) / 2;
      const top = window.screenY + (window.outerHeight - h) / 2;
      window.open(
        `/api/auth/${provider}`,
        `jamming_${provider}_auth`,
        `width=${w},height=${h},left=${left},top=${top}`
      );
    });
  });

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    if (event.data?.type === "JAMMING_OAUTH_SUCCESS" && event.data.user) {
      completeAuth(event.data.user);
    }
  });

  // =========================================================================
  // 3. ROOM CREATION, JOINING & PARTICIPANTS
  // =========================================================================
  function canControlPlayback() {
    if (!currentRoomState || !currentUser?.userId) return true;
    const myId = currentUser.userId;
    return (
      currentRoomState.ownerId === myId ||
      (Array.isArray(currentRoomState.controllers) &&
        currentRoomState.controllers.includes(myId))
    );
  }

  function notifyControlDenied(msg = "Only the host or granted controllers can control playback.") {
    const now = Date.now();
    if (now - controlDeniedToastAt < 1800) return;
    controlDeniedToastAt = now;
    showGlobalToast(msg, 2800);
  }

  function updatePlaybackControlUI() {
    const locked = Boolean(activeRoomCode && currentRoomState && !canControlPlayback());
    const lockTitle = "View-only — ask the host for playback control";
    [
      [playPauseBtn, "Play / Pause"],
      [timelineSlider, "Seek timeline"],
      [searchInput, "Paste any video link & press Enter..."],
      [searchBtn, "Load Video"],
    ].forEach(([el, defaultTitle]) => {
      if (!el) return;
      el.classList.toggle("is-ctrl-locked", locked);
      if (locked) {
        if (!el.dataset.defaultTitle) el.dataset.defaultTitle = el.getAttribute("title") || defaultTitle;
        el.setAttribute("title", lockTitle);
        el.setAttribute("aria-disabled", "true");
      } else {
        if (el.dataset.defaultTitle) {
          el.setAttribute("title", el.dataset.defaultTitle);
        }
        el.removeAttribute("aria-disabled");
      }
    });
    updateAppsControlLockUI();
    renderRoomQueue();
  }

  const ROOM_APPS_CATALOG = {
    youtube: {
      name: "YouTube",
      searchPlaceholder: "Search",
      thumbLabel: "YT",
      categories: ["All", "Music", "Gaming", "Lo-Fi", "Live", "Trailers", "Podcasts", "Trending"],
      defaultCategory: "All",
    },
    soundcloud: {
      name: "SoundCloud",
      searchPlaceholder: "Search SoundCloud tracks...",
      thumbLabel: "SC",
      categories: ["All", "Hip-Hop", "Lo-Fi", "Electronic", "Indie", "Bollywood", "Ambient"],
      defaultCategory: "All",
    },
    audius: {
      name: "Audius",
      searchPlaceholder: "Search Audius music...",
      thumbLabel: "AU",
      categories: ["Trending", "Hip-Hop", "Electronic", "Lo-Fi", "Pop", "Chill"],
      defaultCategory: "Trending",
    },
    twitch: {
      name: "Twitch",
      searchPlaceholder: "Search channel or enter name...",
      thumbLabel: "LIVE",
      categories: ["Top Live", "Just Chatting", "Valorant", "GTA V", "Minecraft", "Music"],
      defaultCategory: "Top Live",
    },
    archive: {
      name: "Internet Archive",
      searchPlaceholder: "Search free movies & concerts...",
      thumbLabel: "IA",
      categories: ["Feature Films", "Sci-Fi", "Cartoons & Anime", "Comedy", "Documentaries", "Concerts"],
      defaultCategory: "Feature Films",
    },
    vimeo: {
      name: "Vimeo",
      searchPlaceholder: "Search Vimeo films...",
      thumbLabel: "VM",
      categories: ["Staff Picks", "Animation", "Short Films", "Music", "Documentary"],
      defaultCategory: "Staff Picks",
    },
    dailymotion: {
      name: "Dailymotion",
      searchPlaceholder: "Search Dailymotion...",
      thumbLabel: "DM",
      categories: ["Featured", "Music", "Movies", "Sports", "News"],
      defaultCategory: "Featured",
    },
    mixcloud: {
      name: "Mixcloud",
      searchPlaceholder: "Search DJ sets & radio...",
      thumbLabel: "MC",
      categories: ["Lo-Fi", "Hip-Hop", "House", "Chillout", "Study"],
      defaultCategory: "Lo-Fi",
    },
    drive: {
      name: "Google Drive",
      searchPlaceholder: "Paste shared Drive link or file ID...",
      isDriveInput: true,
      thumbLabel: "DRIVE",
    },
    local: {
      name: "Local File",
      isLocal: true,
    },
  };

  function formatCompactViewers(count) {
    const n = Number(count);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, "")}M viewers`;
    if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}K viewers`;
    return `${Math.round(n)} viewers`;
  }

  function getAvatarInitial(name) {
    const match = String(name || "").trim().match(/[a-zA-Z0-9]/);
    return match ? match[0].toUpperCase() : "?";
  }

  function buildStageAvatarHtml(avatarUrl, authorName) {
    const safeAvatar = sanitizeMediaHttpUrl(avatarUrl || "");
    if (safeAvatar) {
      return `<span class="room-stage-avatar"><img src="${escapeHtml(safeAvatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" /></span>`;
    }
    return `<span class="room-stage-avatar" aria-hidden="true">${escapeHtml(getAvatarInitial(authorName))}</span>`;
  }

  function buildWaveformBarsHtml(seedStr) {
    const s = String(seedStr || "jam");
    let hash = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    let out = "";
    for (let i = 0; i < 34; i += 1) {
      hash ^= i * 37;
      hash = Math.imul(hash, 16777619);
      const h = 24 + (Math.abs(hash) % 72);
      out += `<span style="height:${h}%"></span>`;
    }
    return out;
  }

  function buildStageQueueBtnHtml(inline = false) {
    return `<button type="button" class="room-stage-queue-btn${inline ? " is-inline" : ""}" data-stage-action="queue" title="Add to queue" aria-label="Add to queue">+</button>`;
  }

  function abortPendingAppsBrowse() {
    appsBrowseSeq += 1;
    if (appsBrowseAbortController) {
      try { appsBrowseAbortController.abort(); } catch (_) {}
      appsBrowseAbortController = null;
    }
  }

  function updateAppsControlLockUI() {
    const locked = Boolean(activeRoomCode && currentRoomState && !canControlPlayback());
    const lockTitle = "View-only — ask the host for playback control";
    if (roomAppLocalCard) {
      roomAppLocalCard.classList.toggle("is-ctrl-locked", locked);
      if (locked) {
        roomAppLocalCard.setAttribute("aria-disabled", "true");
        roomAppLocalCard.setAttribute("title", lockTitle);
      } else {
        roomAppLocalCard.removeAttribute("aria-disabled");
        roomAppLocalCard.setAttribute("title", "Local File");
      }
    }
    if (activeAppsStageId === "drive" && roomAppStageSubmitBtn) {
      roomAppStageSubmitBtn.classList.toggle("is-ctrl-locked", locked);
    } else if (roomAppStageSubmitBtn) {
      roomAppStageSubmitBtn.classList.remove("is-ctrl-locked");
    }
  }

  function normalizeDriveUrlInput(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return "";
    const fromUrl = trimmed.match(/(?:drive\.google\.com\/file\/d\/|drive\.google\.com\/open\?id=)([a-zA-Z0-9_-]{10,})/i);
    if (fromUrl?.[1]) return `https://drive.google.com/file/d/${fromUrl[1]}/preview`;
    if (/^[a-zA-Z0-9_-]{16,80}$/.test(trimmed)) {
      return `https://drive.google.com/file/d/${trimmed}/preview`;
    }
    return sanitizeMediaHttpUrl(trimmed);
  }

  function setAppStageStatus(message = "") {
    if (!roomAppStageStatusEl) return;
    const clean = String(message || "").trim();
    roomAppStageStatusEl.textContent = clean;
    roomAppStageStatusEl.hidden = !clean;
  }

  function renderAppStageResults(items = [], appId = "") {
    if (!roomAppStageResultsEl) return;
    const entry = ROOM_APPS_CATALOG[appId] || {};
    if (!Array.isArray(items) || items.length === 0) {
      roomAppStageResultsEl.innerHTML = "";
      return;
    }

    const playTriangleSvg =
      '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><polygon points="7,4 20,12 7,20"/></svg>';

    roomAppStageResultsEl.innerHTML = items
      .map((item, idx) => {
        const safeUrl = sanitizeMediaHttpUrl(item?.url || "");
        if (!safeUrl) return "";
        const rawTitle = item?.title || "Untitled";
        const rawAuthor = item?.author || entry.name || "";
        const safeUrlAttr = escapeHtml(safeUrl);
        const safeTitle = escapeHtml(rawTitle);
        const safeAuthor = escapeHtml(rawAuthor);
        const safeDur = escapeHtml(item?.duration || "");
        const safeThumb = sanitizeMediaHttpUrl(item?.thumbnail || "");
        const safeGenre = escapeHtml(item?.genre || item?.category || "");
        const durPill = safeDur ? `<span class="room-stage-duration">${safeDur}</span>` : "";

        if (appId === "youtube") {
          const thumbHtml = safeThumb
            ? `<img class="room-yt-thumb" src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
            : "";
          const metaParts = [item?.views, item?.published].map((v) => String(v || "").trim()).filter(Boolean);
          const metaHtml = metaParts.length
            ? `<div class="room-yt-meta">${escapeHtml(metaParts.join(" • "))}</div>`
            : "";
          return `
            <div class="room-yt-card" role="listitem" data-stage-url="${safeUrlAttr}" data-stage-title="${safeTitle}" data-stage-action="play" title="Play ${safeTitle}">
              <div class="room-yt-thumb-wrap">
                ${thumbHtml}
                ${durPill}
                ${buildStageQueueBtnHtml(false)}
              </div>
              <div class="room-yt-info-row">
                ${buildStageAvatarHtml(item?.avatar || "", rawAuthor)}
                <div class="room-yt-text">
                  <div class="room-yt-title">${safeTitle}</div>
                  <div class="room-yt-channel">${safeAuthor}</div>
                  ${metaHtml}
                </div>
              </div>
            </div>
          `;
        }

        if (appId === "soundcloud") {
          const artHtml = safeThumb
            ? `<img src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
            : escapeHtml(entry.thumbLabel || "SC");
          const genreHtml = safeGenre ? `<span class="room-sc-genre-pill">${safeGenre}</span>` : "";
          const durText = safeDur ? `<span>${safeDur}</span>` : "";
          return `
            <div class="room-sc-row" role="listitem" data-stage-url="${safeUrlAttr}" data-stage-title="${safeTitle}" data-stage-action="play" title="Play ${safeTitle}">
              <div class="room-sc-art">${artHtml}</div>
              <div class="room-sc-center">
                <div class="room-sc-head">
                  <span class="room-sc-play-circle" aria-hidden="true">${playTriangleSvg}</span>
                  <div class="room-sc-title-stack">
                    <div class="room-sc-artist">${safeAuthor}</div>
                    <div class="room-sc-title">${safeTitle}</div>
                  </div>
                </div>
                <div class="room-sc-wave-row">
                  <div class="room-sc-waveform" aria-hidden="true">${buildWaveformBarsHtml(item?.id || safeUrl)}</div>
                  <div class="room-sc-meta-tags">${genreHtml}${durText}</div>
                </div>
              </div>
              ${buildStageQueueBtnHtml(true)}
            </div>
          `;
        }

        if (appId === "audius") {
          const artHtml = safeThumb
            ? `<img class="room-audius-art" src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
            : `<span class="room-audius-art" aria-hidden="true"></span>`;
          const genreHtml = safeGenre ? `<span class="room-audius-genre">${safeGenre}</span>` : "";
          return `
            <div class="room-audius-row" role="listitem" data-stage-url="${safeUrlAttr}" data-stage-title="${safeTitle}" data-stage-action="play" title="Play ${safeTitle}">
              <span class="room-audius-idx">
                <span class="room-audius-num">${idx + 1}</span>
                <span class="room-audius-play-glyph" aria-hidden="true">${playTriangleSvg}</span>
              </span>
              ${artHtml}
              <div class="room-audius-meta">
                <div class="room-audius-title">${safeTitle}</div>
                <div class="room-audius-artist">${safeAuthor}</div>
              </div>
              ${genreHtml}
              <span class="room-audius-dur">${safeDur || "--:--"}</span>
              ${buildStageQueueBtnHtml(true)}
            </div>
          `;
        }

        if (appId === "twitch") {
          const thumbHtml = safeThumb
            ? `<img class="room-tw-thumb" src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
            : "";
          const viewersText = formatCompactViewers(item?.viewers);
          const viewersPill = viewersText
            ? `<span class="room-tw-viewers-pill">&#9679; ${escapeHtml(viewersText)}</span>`
            : "";
          const isLive = String(item?.duration || "").toUpperCase() === "LIVE" || !item?.duration;
          const livePill = isLive ? '<span class="room-tw-live-pill">LIVE</span>' : "";
          const tagHtml = safeGenre ? `<span class="room-tw-tag">${safeGenre}</span>` : "";
          return `
            <div class="room-tw-card" role="listitem" data-stage-url="${safeUrlAttr}" data-stage-title="${safeTitle}" data-stage-action="play" title="Watch ${safeTitle}">
              <div class="room-tw-thumb-wrap">
                ${thumbHtml}
                ${livePill}
                ${viewersPill}
                ${buildStageQueueBtnHtml(false)}
              </div>
              <div class="room-tw-info">
                ${buildStageAvatarHtml(item?.avatar || safeThumb, rawAuthor)}
                <div class="room-yt-text">
                  <div class="room-tw-title">${safeTitle}</div>
                  <div class="room-tw-streamer">${safeAuthor}</div>
                  ${tagHtml}
                </div>
              </div>
            </div>
          `;
        }

        if (appId === "archive") {
          const imgHtml = safeThumb
            ? `<img src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
            : "";
          const yearBadge = item?.year ? `<span class="room-arch-badge">${escapeHtml(item.year)}</span>` : "";
          const durBadge = safeDur ? `<span class="room-arch-badge">${safeDur}</span>` : "";
          return `
            <div class="room-arch-card" role="listitem" data-stage-url="${safeUrlAttr}" data-stage-title="${safeTitle}" data-stage-action="play" title="Watch ${safeTitle}">
              <div class="room-arch-poster">
                ${imgHtml}
                ${buildStageQueueBtnHtml(false)}
                ${yearBadge || durBadge ? `<div class="room-arch-badges">${yearBadge}${durBadge}</div>` : ""}
              </div>
              <div class="room-arch-title">${safeTitle}</div>
              <div class="room-arch-creator">${safeAuthor}</div>
            </div>
          `;
        }

        if (appId === "vimeo") {
          const thumbHtml = safeThumb
            ? `<img src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
            : "";
          return `
            <div class="room-vm-card" role="listitem" data-stage-url="${safeUrlAttr}" data-stage-title="${safeTitle}" data-stage-action="play" title="Watch ${safeTitle}">
              <div class="room-vm-thumb-wrap">
                ${thumbHtml}
                <div class="room-vm-play-overlay" aria-hidden="true">
                  <span class="room-vm-play-circle">${playTriangleSvg}</span>
                </div>
                ${durPill}
                ${buildStageQueueBtnHtml(false)}
              </div>
              <div class="room-vm-title">${safeTitle}</div>
              <div class="room-vm-author">${safeAuthor}</div>
            </div>
          `;
        }

        if (appId === "dailymotion") {
          const thumbHtml = safeThumb
            ? `<img src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
            : "";
          return `
            <div class="room-dm-card" role="listitem" data-stage-url="${safeUrlAttr}" data-stage-title="${safeTitle}" data-stage-action="play" title="Watch ${safeTitle}">
              <div class="room-dm-thumb-wrap">
                ${thumbHtml}
                ${durPill}
                ${buildStageQueueBtnHtml(false)}
              </div>
              <div class="room-dm-title">${safeTitle}</div>
              <div class="room-dm-author">${safeAuthor}</div>
            </div>
          `;
        }

        if (appId === "mixcloud") {
          const artHtml = safeThumb
            ? `<img src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
            : "";
          const tags = Array.isArray(item?.tags) ? item.tags.slice(0, 3) : [];
          const durTag = safeDur ? `<span class="room-mc-tag">${safeDur}</span>` : "";
          const tagsHtml = durTag + tags.map((t) => `<span class="room-mc-tag">${escapeHtml(t)}</span>`).join("");
          return `
            <div class="room-mc-card" role="listitem" data-stage-url="${safeUrlAttr}" data-stage-title="${safeTitle}" data-stage-action="play" title="Play ${safeTitle}">
              <div class="room-mc-art">${artHtml}</div>
              <div class="room-mc-meta">
                <div class="room-mc-title">${safeTitle}</div>
                <div class="room-mc-dj">${safeAuthor}</div>
                ${tagsHtml ? `<div class="room-mc-tags">${tagsHtml}</div>` : ""}
              </div>
              ${buildStageQueueBtnHtml(true)}
            </div>
          `;
        }

        const fallbackThumb = safeThumb
          ? `<img class="room-yt-thumb" src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
          : "";
        return `
          <div class="room-yt-card" role="listitem" data-stage-url="${safeUrlAttr}" data-stage-title="${safeTitle}" data-stage-action="play" title="Play ${safeTitle}">
            <div class="room-yt-thumb-wrap">
              ${fallbackThumb}
              ${durPill}
              ${buildStageQueueBtnHtml(false)}
            </div>
            <div class="room-yt-info-row">
              ${buildStageAvatarHtml("", rawAuthor)}
              <div class="room-yt-text">
                <div class="room-yt-title">${safeTitle}</div>
                <div class="room-yt-channel">${safeAuthor}</div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");
  }

  async function fetchAppsBrowseResults(appId, query = "", category = "") {
    const seq = ++appsBrowseSeq;
    if (appsBrowseAbortController) {
      try { appsBrowseAbortController.abort(); } catch (_) {}
    }
    const controller = new AbortController();
    appsBrowseAbortController = controller;

    if (roomAppStageResultsEl) roomAppStageResultsEl.innerHTML = "";
    setAppStageStatus("Loading...");

    try {
      const params = new URLSearchParams({ app: appId });
      if (query) params.set("q", query);
      if (category) params.set("category", category);
      const res = await fetch(`/api/apps/browse?${params.toString()}`, {
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (seq !== appsBrowseSeq || activeAppsStageId !== appId || !roomAppStageEl) return;
      if (!res.ok) {
        setAppStageStatus("Could not load results right now.");
        return;
      }
      const data = await res.json().catch(() => null);
      if (seq !== appsBrowseSeq || activeAppsStageId !== appId || !roomAppStageEl) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      renderAppStageResults(items, appId);
      setAppStageStatus(items.length === 0 ? data?.hint || "No results found." : data?.hint || "");
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (seq !== appsBrowseSeq) return;
      setAppStageStatus("Could not load results right now.");
    } finally {
      if (appsBrowseAbortController === controller) {
        appsBrowseAbortController = null;
      }
    }
  }

  function closeRoomAppStage() {
    abortPendingAppsBrowse();
    activeAppsStageId = null;
    activeAppsStageCategory = "";
    if (roomAppStageEl) {
      roomAppStageEl.remove();
      roomAppStageEl = null;
    }
    roomAppStageSearchInput = null;
    roomAppStageStatusEl = null;
    roomAppStageResultsEl = null;
    roomAppStageSubmitBtn = null;
  }

  function openRoomAppStage(appId) {
    const entry = ROOM_APPS_CATALOG[appId];
    if (!entry) return;
    setRoomAppsOpen(false);

    if (entry.isLocal) {
      if (activeRoomCode && !canControlPlayback()) {
        notifyControlDenied();
        return;
      }
      openLocalFilePicker(false);
      return;
    }

    if (!videoStage) return;
    closeRoomAppStage();
    activeAppsStageId = appId;
    const categories = Array.isArray(entry.categories) ? entry.categories : [];
    activeAppsStageCategory = entry.defaultCategory || categories[0] || "";

    const tileSvg = roomAppsGrid?.querySelector(
      `.room-app-tile[data-app-id="${appId}"] .room-app-tile-icon svg`
    );
    const brandIconHtml = tileSvg ? tileSvg.outerHTML : "";

    const searchFormHtml = entry.isDriveInput
      ? `
        <form class="room-app-stage-search-form" id="room-app-stage-search-form">
          <div class="room-app-stage-search-pill">
            <input
              type="text"
              class="room-app-stage-search-input"
              id="room-app-stage-search-input"
              placeholder="${escapeHtml(entry.searchPlaceholder || "Paste shared Drive link or file ID...")}"
              autocomplete="off"
              aria-label="${escapeHtml(entry.name)}"
            />
          </div>
          <button type="submit" class="room-app-stage-btn" id="room-app-stage-submit-btn">Play</button>
          <button type="button" class="room-app-stage-btn is-secondary" id="room-app-stage-drive-queue-btn" title="Add to queue">+</button>
        </form>
      `
      : `
        <form class="room-app-stage-search-form" id="room-app-stage-search-form">
          <div class="room-app-stage-search-pill">
            <input
              type="text"
              class="room-app-stage-search-input"
              id="room-app-stage-search-input"
              placeholder="${escapeHtml(entry.searchPlaceholder || "Search...")}"
              autocomplete="off"
              aria-label="Search ${escapeHtml(entry.name)}"
            />
            <button type="submit" class="room-app-stage-search-icon-btn" id="room-app-stage-submit-btn" title="Search" aria-label="Search">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7"></circle>
                <line x1="20" y1="20" x2="16.2" y2="16.2"></line>
              </svg>
            </button>
          </div>
        </form>
      `;

    const chipsHtml = categories.length
      ? `
        <div class="room-app-stage-chips" id="room-app-stage-chips" role="tablist" aria-label="Categories">
          ${categories
            .map(
              (cat) =>
                `<button type="button" class="room-stage-chip${cat === activeAppsStageCategory ? " is-active" : ""}" data-stage-category="${escapeHtml(cat)}" role="tab" aria-selected="${cat === activeAppsStageCategory ? "true" : "false"}">${escapeHtml(cat)}</button>`
            )
            .join("")}
        </div>
      `
      : "";

    const ytMiniRailHtml =
      appId === "youtube"
        ? `
          <nav class="room-yt-mini-rail" aria-label="YouTube sections">
            <button type="button" class="room-yt-rail-btn is-active" data-yt-rail="All" title="Home">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6.5h-5V21H4a1 1 0 0 1-1-1z"></path>
              </svg>
              <span>Home</span>
            </button>
            <button type="button" class="room-yt-rail-btn" data-yt-rail="Trending" title="Trending">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 2c.5 3.5 3.5 5 5.5 7.5A7.5 7.5 0 1 1 6.2 14c0-2.5 1.3-4.5 2.8-6 .2 1.8 1.2 2.5 2 2.5C11 7 10.8 4.5 12 2z"></path>
              </svg>
              <span>Trending</span>
            </button>
            <button type="button" class="room-yt-rail-btn" data-yt-rail="Music" title="Music">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 18V5l12-2v13"></path>
                <circle cx="6" cy="18" r="3"></circle>
                <circle cx="18" cy="16" r="3"></circle>
              </svg>
              <span>Music</span>
            </button>
          </nav>
        `
        : "";

    const stage = document.createElement("div");
    stage.id = "room-app-stage";
    stage.className = "room-app-stage";
    stage.dataset.app = appId;
    stage.setAttribute("role", "region");
    stage.setAttribute("aria-label", entry.name);
    stage.innerHTML = `
      <div class="room-app-stage-bar">
        <button type="button" class="room-app-stage-back-btn" id="room-app-stage-close-btn" title="Back" aria-label="Close ${escapeHtml(entry.name)}">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="19" y1="12" x2="5" y2="12"></line>
            <polyline points="12 19 5 12 12 5"></polyline>
          </svg>
        </button>
        <div class="room-app-stage-brand">
          ${brandIconHtml}
          <span class="room-app-stage-brand-name">${escapeHtml(entry.name)}</span>
        </div>
        ${searchFormHtml}
      </div>
      ${chipsHtml}
      <div class="room-app-stage-main">
        ${ytMiniRailHtml}
        <div class="room-app-stage-body">
          <div class="room-app-stage-status" id="room-app-stage-status" hidden></div>
          <div class="room-app-stage-results layout-${escapeHtml(appId)}" id="room-app-stage-results" role="list"></div>
        </div>
      </div>
    `;

    videoStage.appendChild(stage);
    roomAppStageEl = stage;
    roomAppStageSearchInput = stage.querySelector("#room-app-stage-search-input");
    roomAppStageStatusEl = stage.querySelector("#room-app-stage-status");
    roomAppStageResultsEl = stage.querySelector("#room-app-stage-results");
    roomAppStageSubmitBtn = stage.querySelector("#room-app-stage-submit-btn");

    const syncStageCategoryActiveUI = (selectedCat) => {
      stage.querySelectorAll(".room-stage-chip").forEach((chip) => {
        const active = chip.dataset.stageCategory === selectedCat;
        chip.classList.toggle("is-active", active);
        chip.setAttribute("aria-selected", active ? "true" : "false");
      });
      stage.querySelectorAll(".room-yt-rail-btn").forEach((btn) => {
        btn.classList.toggle("is-active", btn.dataset.ytRail === selectedCat);
      });
    };

    stage.querySelector("#room-app-stage-close-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      closeRoomAppStage();
    });

    stage.querySelector("#room-app-stage-chips")?.addEventListener("click", (e) => {
      const chip = e.target.closest(".room-stage-chip");
      const cat = chip?.dataset?.stageCategory;
      if (!cat) return;
      activeAppsStageCategory = cat;
      syncStageCategoryActiveUI(cat);
      if (roomAppStageSearchInput) roomAppStageSearchInput.value = "";
      fetchAppsBrowseResults(appId, "", cat);
    });

    stage.querySelector(".room-yt-mini-rail")?.addEventListener("click", (e) => {
      const railBtn = e.target.closest(".room-yt-rail-btn");
      const cat = railBtn?.dataset?.ytRail;
      if (!cat) return;
      activeAppsStageCategory = cat;
      syncStageCategoryActiveUI(cat);
      if (roomAppStageSearchInput) roomAppStageSearchInput.value = "";
      fetchAppsBrowseResults(appId, "", cat);
    });

    stage.querySelector("#room-app-stage-search-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const raw = roomAppStageSearchInput?.value.trim() || "";
      if (entry.isDriveInput) {
        if (activeRoomCode && !canControlPlayback()) {
          notifyControlDenied();
          return;
        }
        const driveUrl = normalizeDriveUrlInput(raw);
        if (!driveUrl) {
          showGlobalToast("Please enter a valid Google Drive video link or file ID.");
          return;
        }
        if (searchInput) searchInput.value = driveUrl;
        closeRoomAppStage();
        loadMediaEmbed(driveUrl, true);
        return;
      }
      fetchAppsBrowseResults(appId, raw, activeAppsStageCategory);
    });

    stage.querySelector("#room-app-stage-drive-queue-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const driveUrl = normalizeDriveUrlInput(roomAppStageSearchInput?.value || "");
      if (!driveUrl) {
        showGlobalToast("Please enter a valid Google Drive video link or file ID.");
        return;
      }
      if (emitQueueAdd(driveUrl, "Google Drive Video") && roomAppStageSearchInput) {
        roomAppStageSearchInput.value = "";
      }
    });

    roomAppStageResultsEl?.addEventListener("click", (e) => {
      const queueBtn = e.target.closest('[data-stage-action="queue"]');
      const card = e.target.closest("[data-stage-url]");
      if (!card) return;
      const targetUrl = card.dataset.stageUrl || "";
      const targetTitle = card.dataset.stageTitle || "";
      if (!targetUrl) return;
      if (queueBtn) {
        e.stopPropagation();
        emitQueueAdd(targetUrl, targetTitle);
        return;
      }
      if (activeRoomCode && !canControlPlayback()) {
        notifyControlDenied();
        return;
      }
      if (searchInput) searchInput.value = targetUrl;
      closeRoomAppStage();
      loadMediaEmbed(targetUrl, true);
    });

    updateAppsControlLockUI();

    if (entry.isDriveInput) {
      setAppStageStatus("Paste a shared Google Drive video link or file ID above (set sharing to 'Anyone with the link').");
      setTimeout(() => roomAppStageSearchInput?.focus(), 20);
      return;
    }

    fetchAppsBrowseResults(appId, "", activeAppsStageCategory);
  }

  function setRoomAppsOpen(nextOpen) {
    isRoomAppsOpen = Boolean(nextOpen);
    if (roomAppsModal) {
      roomAppsModal.hidden = !isRoomAppsOpen;
    }
    navAppsBtn?.setAttribute("aria-expanded", isRoomAppsOpen ? "true" : "false");
    if (isRoomAppsOpen) {
      setRoomUsersPopoverOpen(false);
      setRoomMobileMenuOpen(false);
      closeOpenNotifPopups();
      updateAppsControlLockUI();
    }
  }

  function getQueuePlatformLabel(rawUrl, mediaType = "") {
    const t = String(mediaType || "").toLowerCase();
    if (t === "youtube") return "YouTube";
    if (t === "soundcloud") return "SoundCloud";
    if (t === "mixcloud") return "Mixcloud";
    if (t === "audius") return "Audius";
    if (t === "archive") return "Archive";
    if (t === "vimeo") return "Vimeo";
    if (t === "dailymotion") return "Dailymotion";
    if (t === "twitch") return "Twitch";
    if (t === "drive") return "Drive";
    if (t === "hls") return "HLS";
    if (t === "video" || t === "direct") return "Video";
    const inferred = parseMediaUrl(rawUrl)?.platform || "";
    if (inferred === "YOUTUBE") return "YouTube";
    if (inferred === "SOUNDCLOUD") return "SoundCloud";
    if (inferred === "MIXCLOUD") return "Mixcloud";
    if (inferred === "AUDIUS") return "Audius";
    if (inferred === "VIMEO") return "Vimeo";
    if (inferred === "DAILYMOTION") return "Dailymotion";
    if (inferred === "TWITCH") return "Twitch";
    if (inferred === "DRIVE") return "Drive";
    if (inferred === "HLS") return "HLS";
    if (inferred === "DIRECT") return "Video";
    if (/^https?:\/\/(?:www\.)?archive\.org\/details\//i.test(String(rawUrl || ""))) return "Archive";
    return "Web";
  }

  function getQueueDisplayTitle(item) {
    if (item?.title && String(item.title).trim()) return String(item.title).trim();
    const raw = String(item?.url || "").trim();
    if (!raw) return "Queued Media";
    try {
      const target = raw.startsWith("/api/media/proxy?")
        ? new URL(new URL(raw, window.location.origin).searchParams.get("url") || raw)
        : new URL(raw);
      const host = target.hostname.replace(/^www\./i, "");
      const seg = target.pathname.split("/").filter(Boolean).pop() || "";
      return seg ? `${host}/${decodeURIComponent(seg)}` : host;
    } catch {
      return raw.slice(0, 60);
    }
  }

  function updateQueueBadges() {
    const count = Array.isArray(roomQueue) ? roomQueue.length : 0;
    const label = count > 99 ? "99+" : String(count);
    if (roomQueueCount) {
      roomQueueCount.textContent = label;
      roomQueueCount.hidden = count === 0;
    }
    if (roomQueueTotal) {
      roomQueueTotal.textContent = String(count);
    }
  }

  function renderRoomQueue() {
    updateQueueBadges();
    const count = Array.isArray(roomQueue) ? roomQueue.length : 0;
    const canCtrl = !activeRoomCode || canControlPlayback();
    if (roomQueueClearBtn) {
      roomQueueClearBtn.hidden = !(canCtrl && count > 0);
    }
    if (roomQueueEmpty) {
      roomQueueEmpty.hidden = count > 0;
    }
    if (!roomQueueList) return;
    if (count === 0) {
      roomQueueList.innerHTML = "";
      return;
    }
    roomQueueList.innerHTML = roomQueue
      .map((item, idx) => {
        const safeId = escapeHtml(item.id || "");
        const safeTitle = escapeHtml(getQueueDisplayTitle(item));
        const safeUrl = escapeHtml(item.url || "");
        const safePlatform = escapeHtml(getQueuePlatformLabel(item.url, item.mediaType));
        const safeAdder = escapeHtml(item.addedByName || "Jammer");
        const actionsHtml = canCtrl
          ? `
            <div class="room-queue-item-actions">
              <button type="button" class="room-queue-item-btn is-play" data-q-action="play" data-q-id="${safeId}" title="Play now">Play</button>
              <button type="button" class="room-queue-item-btn" data-q-action="up" data-q-id="${safeId}" title="Move up" ${idx === 0 ? "disabled" : ""}>&#9650;</button>
              <button type="button" class="room-queue-item-btn" data-q-action="down" data-q-id="${safeId}" title="Move down" ${idx === count - 1 ? "disabled" : ""}>&#9660;</button>
              <button type="button" class="room-queue-item-btn is-remove" data-q-action="remove" data-q-id="${safeId}" title="Remove">&times;</button>
            </div>
          `
          : "";
        return `
          <div class="room-queue-item" data-q-id="${safeId}">
            <div class="room-queue-item-top">
              <div class="room-queue-item-info">
                <div class="room-queue-item-title" title="${safeUrl}">${safeTitle}</div>
                <div class="room-queue-item-sub">
                  <span class="room-queue-platform-pill">${safePlatform}</span>
                  <span class="room-queue-added-by">Added by ${safeAdder}</span>
                </div>
              </div>
            </div>
            ${actionsHtml}
          </div>
        `;
      })
      .join("");
  }

  function setRoomQueueOpen(nextOpen, { scrollIntoView = false } = {}) {
    isRoomQueueOpen = Boolean(nextOpen);
    roomChatBox?.classList.toggle("is-queue-open", isRoomQueueOpen);
    if (roomQueuePanel) {
      roomQueuePanel.hidden = !isRoomQueueOpen;
    }
    if (roomQueueToggleBtn) {
      roomQueueToggleBtn.setAttribute("aria-expanded", isRoomQueueOpen ? "true" : "false");
      roomQueueToggleBtn.setAttribute("title", isRoomQueueOpen ? "Chat" : "Queue");
      roomQueueToggleBtn.setAttribute("aria-label", isRoomQueueOpen ? "Back to Chat" : "Show Queue");
    }
    if (isRoomQueueOpen) {
      gifPopover?.classList.remove("show");
      syncChatTopOffset();
      renderRoomQueue();
      if (scrollIntoView && roomChatBox) {
        try {
          roomChatBox.scrollIntoView({
            behavior: document.body.classList.contains("reduced-motion") ? "auto" : "smooth",
            block: "nearest",
          });
        } catch (_) {}
      }
    }
    saveViewState();
  }

  function emitQueueAdd(rawUrl, title = "") {
    const safeUrl = sanitizeMediaHttpUrl(rawUrl);
    if (!safeUrl) {
      showGlobalToast("Please enter a valid http:// or https:// URL.");
      return false;
    }
    if (!activeRoomCode) {
      showGlobalToast("Join a room to queue videos and tracks.");
      return false;
    }
    const parsed = parseMediaUrl(safeUrl);
    const cleanTitle = typeof title === "string" ? title.trim().slice(0, 120) : "";
    socket.emit("queue-add", {
      roomCode: activeRoomCode,
      url: safeUrl,
      ...(cleanTitle ? { title: cleanTitle } : {}),
      mediaType: parsed?.type || "",
    });
    showGlobalToast("Added to queue", 1800);
    return true;
  }

  function maybeAutoAdvanceQueue() {
    if (!activeRoomCode || !canControlPlayback()) return;
    if (!Array.isArray(roomQueue) || roomQueue.length === 0) return;
    if (queueAutoAdvanceInFlight) return;
    queueAutoAdvanceInFlight = true;
    clearTimeout(queueAutoAdvanceResetTimer);
    queueAutoAdvanceResetTimer = setTimeout(() => {
      queueAutoAdvanceInFlight = false;
    }, 3500);
    socket.emit("queue-next", {
      roomCode: activeRoomCode,
      expectedItemId: roomQueue[0]?.id || "",
    });
  }

  navAppsBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setRoomAppsOpen(!isRoomAppsOpen);
  });

  roomAppsCloseBtn?.addEventListener("click", () => setRoomAppsOpen(false));

  roomAppsModal?.addEventListener("click", (e) => {
    if (e.target === roomAppsModal) setRoomAppsOpen(false);
  });

  roomAppsGrid?.addEventListener("click", (e) => {
    const tile = e.target.closest(".room-app-tile");
    if (!tile?.dataset?.appId) return;
    openRoomAppStage(tile.dataset.appId);
  });

  roomQueueToggleBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setRoomQueueOpen(!isRoomQueueOpen);
  });

  roomQueueClearBtn?.addEventListener("click", () => {
    if (activeRoomCode && !canControlPlayback()) {
      notifyControlDenied();
      return;
    }
    if (!activeRoomCode) return;
    socket.emit("queue-clear", { roomCode: activeRoomCode });
  });

  roomQueueList?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-q-action]");
    if (!btn) return;
    if (activeRoomCode && !canControlPlayback()) {
      notifyControlDenied();
      return;
    }
    const action = btn.dataset.qAction;
    const itemId = btn.dataset.qId;
    if (!activeRoomCode || !itemId) return;
    if (action === "play") {
      socket.emit("queue-play", { roomCode: activeRoomCode, itemId });
    } else if (action === "up") {
      socket.emit("queue-reorder", { roomCode: activeRoomCode, itemId, direction: "up" });
    } else if (action === "down") {
      socket.emit("queue-reorder", { roomCode: activeRoomCode, itemId, direction: "down" });
    } else if (action === "remove") {
      socket.emit("queue-remove", { roomCode: activeRoomCode, itemId });
    }
  });

  function setRoomUsersPopoverOpen(nextOpen) {
    isRoomUsersOpen = Boolean(nextOpen);
    roomUsersAnchor?.classList.toggle("is-open", isRoomUsersOpen);
    roomUsersBtn?.setAttribute("aria-expanded", isRoomUsersOpen ? "true" : "false");
  }

  function setRoomMobileMenuSubpanel(panelName) {
    const showParticipants = panelName === "participants";
    const showNotifs = panelName === "notifs";
    if (roomMobParticipantsPanel) roomMobParticipantsPanel.hidden = !showParticipants;
    roomMobParticipantsBtn?.setAttribute("aria-expanded", showParticipants ? "true" : "false");
    if (roomMobNotifsPanel) roomMobNotifsPanel.hidden = !showNotifs;
    roomMobNotifsBtn?.setAttribute("aria-expanded", showNotifs ? "true" : "false");
  }

  function setRoomMobileMenuOpen(nextOpen) {
    isRoomMobileMenuOpen = Boolean(nextOpen);
    if (roomMobileMenuPopover) roomMobileMenuPopover.hidden = !isRoomMobileMenuOpen;
    roomMobileMenuAnchor?.classList.toggle("is-open", isRoomMobileMenuOpen);
    roomMobileMenuBtn?.setAttribute("aria-expanded", isRoomMobileMenuOpen ? "true" : "false");
    if (isRoomMobileMenuOpen) {
      closeOpenNotifPopups();
      setRoomUsersPopoverOpen(false);
    } else {
      setRoomMobileMenuSubpanel(null);
    }
  }

  roomMobileMenuBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setRoomMobileMenuOpen(!isRoomMobileMenuOpen);
  });

  roomMobileMenuPopover?.addEventListener("click", (e) => {
    e.stopPropagation();
  });

  roomMobAppsBtn?.addEventListener("click", () => {
    setRoomMobileMenuOpen(false);
    setRoomAppsOpen(true);
  });

  roomMobRoomCodeBtn?.addEventListener("click", () => {
    if (!activeRoomCode) return;
    navigator.clipboard?.writeText(activeRoomCode).catch?.(() => {});
    if (roomMobRoomCode) roomMobRoomCode.textContent = "COPIED!";
    clearTimeout(copyMobRoomCodeTimer);
    copyMobRoomCodeTimer = setTimeout(() => {
      if (roomMobRoomCode) roomMobRoomCode.textContent = activeRoomCode || "------";
    }, 1000);
  });

  roomMobParticipantsBtn?.addEventListener("click", () => {
    const isOpen = Boolean(roomMobParticipantsPanel && !roomMobParticipantsPanel.hidden);
    setRoomMobileMenuSubpanel(isOpen ? null : "participants");
  });

  roomMobNotifsBtn?.addEventListener("click", () => {
    const isOpen = Boolean(roomMobNotifsPanel && !roomMobNotifsPanel.hidden);
    if (!isOpen) {
      roomChatHasUnread = false;
      (Array.isArray(currentUser?.friendRequests) ? currentUser.friendRequests : []).forEach(
        (req) => {
          if (req?.fromUserId) seenFriendRequestIds.add(req.fromUserId);
        }
      );
      renderNotificationsPopup();
    }
    setRoomMobileMenuSubpanel(isOpen ? null : "notifs");
  });

  roomUsersBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setRoomMobileMenuOpen(false);
    setRoomUsersPopoverOpen(!isRoomUsersOpen);
  });

  roomUsersPopover?.addEventListener("click", (e) => {
    e.stopPropagation();
  });

  document.addEventListener("click", (e) => {
    if (isRoomUsersOpen && roomUsersAnchor && !roomUsersAnchor.contains(e.target)) {
      setRoomUsersPopoverOpen(false);
    }
    if (
      isRoomMobileMenuOpen &&
      roomMobileMenuAnchor &&
      !roomMobileMenuAnchor.contains(e.target)
    ) {
      setRoomMobileMenuOpen(false);
    }
  });

  function resolvePinnedPartner(room) {
    const participants = Array.isArray(room?.participants) ? room.participants : [];
    const remotes = participants.filter((p) => p.userId && p.userId !== currentUser?.userId);
    if (remotes.length === 0) return null;

    if (pinnedUserId) {
      const explicit = remotes.find((p) => p.userId === pinnedUserId);
      if (explicit) return explicit;
    }

    const withLiveVideo = remotes.find((p) => hasPeerLiveVideo(p.userId));
    if (withLiveVideo) return withLiveVideo;

    const activeCaller = remotes.find((p) => roomActiveCallers.has(p.userId));
    if (activeCaller) return activeCaller;

    return remotes[0];
  }

  function populateRoomParticipantList(containerEl, room) {
    if (!containerEl) return;
    const participants = Array.isArray(room?.participants) ? room.participants : [];
    const isHost = Boolean(currentUser?.userId && room?.ownerId === currentUser.userId);
    const controllers = Array.isArray(room?.controllers) ? room.controllers : [];

    containerEl.innerHTML = participants
      .map((p) => {
        const isMe = Boolean(currentUser?.userId && p.userId === currentUser.userId);
        const isRowHost = p.userId === room?.ownerId;
        const isRowCtrl = !isRowHost && controllers.includes(p.userId);
        const isRowPinned = !isMe && partnerUserId === p.userId;
        const isExplicitPin = !isMe && pinnedUserId === p.userId;
        const hasVideo = isMe
          ? isVideoOn && hasLiveLocalVideoTrack(localStream)
          : hasPeerLiveVideo(p.userId);
        const isMicMuted = isMe
          ? !isMicOn
          : roomParticipantMicState.has(p.userId)
            ? Boolean(roomParticipantMicState.get(p.userId))
            : true;
        const avatarSrc = resolveAssetSrc(p.profilePic, isMe ? "img/dev.jpg" : "img/yuss.jpg");
        const safeName = escapeHtml(p.fullName || (isMe ? "You" : "Jammer"));
        const safeId = escapeHtml(p.userId || "");

        const badges = [];
        if (isRowHost) badges.push('<span class="room-user-badge is-host">Host</span>');
        else if (isRowCtrl) badges.push('<span class="room-user-badge is-ctrl">Ctrl</span>');
        if (isRowPinned) badges.push('<span class="room-user-badge is-pinned">Pinned</span>');

        const mediaStatus = `${hasVideo ? '<span class="room-user-media-dot is-cam" title="Camera on"></span>' : ""}${!isMicMuted ? '<span class="room-user-media-dot is-mic" title="Mic on"></span>' : ""}`;

        const actions = [];
        if (!isMe && p.userId) {
          actions.push(
            `<button type="button" class="room-user-action-btn${isExplicitPin ? " is-active" : ""}" data-pin-user="${safeId}" title="${isExplicitPin ? "Unpin video" : "Pin video"}">${isExplicitPin ? "Pinned" : "Pin"}</button>`
          );
        }
        if (isHost && !isRowHost && p.userId) {
          actions.push(
            `<button type="button" class="room-user-action-btn${isRowCtrl ? " is-active" : ""}" data-ctrl-user="${safeId}" title="${isRowCtrl ? "Remove playback control" : "Allow playback control"}">${isRowCtrl ? "Revoke" : "Ctrl"}</button>`
          );
        }

        return `
          <div class="room-user-row" data-user-id="${safeId}">
            <button type="button" class="room-user-identity" data-profile-user="${safeId}">
              <img src="${escapeHtml(avatarSrc)}" alt="" class="room-user-avatar" />
              <span class="room-user-meta">
                <span class="room-user-name">${safeName}${isMe ? " (You)" : ""}</span>
                <span class="room-user-badges">${badges.join("")}${mediaStatus}</span>
              </span>
            </button>
            ${actions.length ? `<div class="room-user-actions">${actions.join("")}</div>` : ""}
          </div>`;
      })
      .join("");

    containerEl.querySelectorAll("[data-profile-user]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = btn.dataset.profileUser;
        if (!uid) return;
        if (uid === currentUser?.userId) {
          setRoomUsersPopoverOpen(false);
          setRoomMobileMenuOpen(false);
          navigateTo("/account");
          return;
        }
        const target = participants.find((p) => p.userId === uid);
        if (target) {
          setRoomUsersPopoverOpen(false);
          setRoomMobileMenuOpen(false);
          openOtherUserProfileModal(target);
        }
      });
    });

    containerEl.querySelectorAll("[data-pin-user]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const uid = btn.dataset.pinUser;
        if (!uid) return;
        pinnedUserId = pinnedUserId === uid ? null : uid;
        if (currentRoomState) updateParticipantsBar(currentRoomState);
      });
    });

    containerEl.querySelectorAll("[data-ctrl-user]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const uid = btn.dataset.ctrlUser;
        if (!uid || !activeRoomCode) return;
        socket.emit("room-toggle-controller", {
          roomCode: activeRoomCode,
          targetUserId: uid,
        });
      });
    });
  }

  function renderRoomParticipantsPopover(room) {
    const participants = Array.isArray(room?.participants) ? room.participants : [];
    const count = participants.length || 1;
    if (roomUsersCount) roomUsersCount.textContent = String(count);
    if (roomUsersPopoverCount) roomUsersPopoverCount.textContent = String(count);
    if (roomMobUsersCount) roomMobUsersCount.textContent = String(count);
    populateRoomParticipantList(roomUsersList, room);
    populateRoomParticipantList(roomMobParticipantsList, room);
  }

  function updateParticipantsBar(room) {
    if (!room || !Array.isArray(room.participants)) return;
    currentRoomState = room;
    const participantIds = new Set(room.participants.map((p) => p.userId).filter(Boolean));

    if (pinnedUserId && !participantIds.has(pinnedUserId)) {
      pinnedUserId = null;
    }
    Array.from(roomActiveCallers.keys()).forEach((uid) => {
      if (!participantIds.has(uid)) roomActiveCallers.delete(uid);
    });
    Array.from(roomParticipantMicState.keys()).forEach((uid) => {
      if (!participantIds.has(uid)) roomParticipantMicState.delete(uid);
    });
    Array.from(roomPeerConnections.keys()).forEach((uid) => {
      if (!participantIds.has(uid)) closeSingleRoomPeer(uid);
    });

    const me =
      room.participants.find((p) => p.userId === currentUser?.userId) ||
      currentUser;
    const partner = resolvePinnedPartner(room);

    partnerUserId = partner?.userId || null;
    partnerProfileData = partner ? { ...partner } : null;
    const pinnedPeer = partnerUserId ? roomPeerConnections.get(partnerUserId) : null;
    partnerSocketId =
      pinnedPeer?.remoteSocketId ||
      (partnerUserId ? roomActiveCallers.get(partnerUserId)?.socketId : null) ||
      null;
    isPartnerMicMuted = partnerUserId
      ? roomParticipantMicState.has(partnerUserId)
        ? Boolean(roomParticipantMicState.get(partnerUserId))
        : true
      : true;
    partnerInCall = Boolean(
      partnerUserId &&
        (roomActiveCallers.has(partnerUserId) ||
          (pinnedPeer?.stream &&
            pinnedPeer.stream.getTracks().some((t) => t.readyState === "live" && !t.muted)))
    );
    remoteStream = pinnedPeer?.stream || null;
    peerConnection = pinnedPeer?.pc || null;

    remoteCallTile?.classList.toggle("has-partner", Boolean(partner?.userId));

    if (me) {
      const myAvatarSrc = resolveAssetSrc(me.profilePic, "img/dev.jpg");
      if (p1Name) p1Name.textContent = me.fullName || "You";
      if (p1Avatar) p1Avatar.src = myAvatarSrc;
      if (cinemaLocalAvatar) cinemaLocalAvatar.src = myAvatarSrc;
    }

    if (partner) {
      const partnerLabel = partner.fullName || "Partner";
      const partnerAvatarSrc = resolveAssetSrc(partner.profilePic, "img/yuss.jpg");
      if (p2Name) p2Name.textContent = partnerLabel;
      if (p2Avatar) {
        p2Avatar.src = partnerAvatarSrc;
        p2Avatar.style.opacity = "1";
      }
      if (cinemaRemoteAvatar) cinemaRemoteAvatar.src = partnerAvatarSrc;
    } else {
      if (p2Name) p2Name.textContent = "Waiting...";
      if (p2Avatar) {
        p2Avatar.src = "/img/yuss.jpg";
        p2Avatar.style.opacity = "0.35";
      }
      if (cinemaRemoteAvatar) cinemaRemoteAvatar.src = "/img/yuss.jpg";
    }

    renderRoomParticipantsPopover(room);
    updatePlaybackControlUI();
    syncAllRoomPeerMedia();
    updateCallUI();

    if (hasLocalCallActive() && localStream) {
      syncAllRoomPeerOffers();
    }
  }

  async function enterRoom(room) {
    const previousRoomCode = activeRoomCode;
    if (previousRoomCode && previousRoomCode !== room.roomCode) {
      extensionExternalTabOpen = false;
      updateSyncedTabBadge();
      endCall(Boolean(currentUser));
      if (currentUser) {
        socket.emit("leave-room", { roomCode: previousRoomCode, user: currentUser });
      }
      partnerSpotifyTrack = null;
      renderSpotifyPresenceIndicators();
    } else {
      endCall(false);
    }
    activeRoomCode = room.roomCode;
    activeSocialView = false;
    activeDmFriendId = null;
    endDmVoiceCall(true);
    activeRoomBadge?.classList.remove("is-copied");
    if (displayRoomName) {
      displayRoomName.textContent = String(room.roomName || "").trim() || "Room";
    }
    if (displayRoomCode) displayRoomCode.textContent = activeRoomCode;
    if (roomMobRoomCode) roomMobRoomCode.textContent = activeRoomCode;

    closeDeleteConfirmModal();
    closeHelpModal();
    closeSettingsModal();
    closeProfileViewModal();
    createModal?.classList.remove("active");
    joinModal?.classList.remove("active");
    if (sectionSocial) {
      sectionSocial.style.display = "none";
      sectionSocial.classList.remove("dm-chat-open");
    }
    if (section1) section1.style.display = "none";
    if (section2) section2.style.display = "block";
    if (typeof enterRoomHubMode === "function") enterRoomHubMode(room);
    updateMobileBottomNav();
    const targetRoomPath = `/room/${room.roomCode}`;
    if (normalizeRoutePath(window.location.pathname) !== targetRoomPath) {
      window.history.pushState({}, "", targetRoomPath);
    }
    syncChatTopOffset();
    if (messagesContainer) messagesContainer.innerHTML = "";
    clearRoomTypingUsers();
    roomParticipantMicState.clear();
    roomActiveCallers.clear();
    hostPendingJoinRequests.clear();
    renderHostJoinRequestsStack();
    pinnedUserId = null;
    setRoomUsersPopoverOpen(false);
    setRoomMobileMenuOpen(false);
    setRoomAppsOpen(false);
    closeRoomAppStage();
    setRoomQueueOpen(false);
    if (
      activeRoomCode &&
      lastRestoredWatchQueueOpen &&
      !section2?.classList.contains("hub-mode")
    ) {
      lastRestoredWatchQueueOpen = false;
      setRoomQueueOpen(true);
    } else {
      lastRestoredWatchQueueOpen = false;
    }
    roomQueue = Array.isArray(room?.queue) ? room.queue : [];
    queueAutoAdvanceInFlight = false;
    clearTimeout(queueAutoAdvanceResetTimer);
    renderRoomQueue();
    startDriftSyncLoop();
    if (searchInput) searchInput.value = "";
    renderedMessageIds.clear();
    renderedRoomMessages.clear();
    pendingSyncState = null;
    currentMediaUrl = "";
    partnerLocalFile = null;
    pickingForPartnerPrompt = false;
    extensionExternalTabOpen = false;
    updateSyncedTabBadge();
    hideLocalFileBanner();
    clearReplyTarget();
    destroyActivePlayer();

    updateParticipantsBar(room);

    // Load saved message history before joining live stream to keep chronological order
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(activeRoomCode)}/messages`, {
        credentials: "same-origin",
      });
      if (activeRoomCode !== room.roomCode) return;
      if (res.ok) {
        const history = await res.json();
        if (Array.isArray(history)) history.forEach(appendMessage);
      }
    } catch (_) {}

    if (activeRoomCode !== room.roomCode) return;
    socket.emit("join-room", {
      roomCode: activeRoomCode,
      user: currentUser,
      isMicMuted: !isMicOn,
    });

    if (room.mediaUrl) {
      const cleanMediaUrl = String(room.mediaUrl).trim();
      const roomMediaType = typeof room.mediaType === "string" ? room.mediaType.trim() : null;
      currentMediaUrl = sanitizeMediaHttpUrl(cleanMediaUrl) || cleanMediaUrl;
      if (searchInput) searchInput.value = cleanMediaUrl;
      const playbackState = room.playback ? makePlaybackSnapshot(room.playback) : null;
      loadMediaEmbed(cleanMediaUrl, false, playbackState, roomMediaType);
    } else if (room.mediaType === "local" && room.localFileName) {
      partnerLocalFile = {
        fileName: String(room.localFileName).trim(),
        userName: String(room.localFileBy || "Partner").trim() || "Partner",
      };
      if (room.playback) {
        pendingSyncState = makePlaybackSnapshot(room.playback);
      }
      showLocalFileBanner(partnerLocalFile.fileName, partnerLocalFile.userName);
    }
  }

  socket.on("connect", () => {
    if (currentUser?.userId) {
      socket.emit("register-user", { userId: currentUser.userId });
      if (!initialAuthCheckInFlight && Date.now() - lastAuthSyncAt > 3000) {
        syncCurrentUserFromServer();
      }
    }
    if (activeRoomCode && currentUser) {
      if (hasLocalCallActive()) needsCallResync = true;
      socket.emit("join-room", {
        roomCode: activeRoomCode,
        user: currentUser,
        isMicMuted: !isMicOn,
      });
    }
  });

  socket.on("friend-request-received", ({ request } = {}) => {
    if (!currentUser?.userId || !request?.fromUserId) return;
    if (request.fromUserId === currentUser.userId) return;
    const prevReqs = Array.isArray(currentUser.friendRequests) ? currentUser.friendRequests : [];
    const filtered = prevReqs.filter((r) => r.fromUserId !== request.fromUserId);
    currentUser.friendRequests = [request, ...filtered];
    seenFriendRequestIds.delete(request.fromUserId);
    localStorage.setItem("jamming_user", JSON.stringify(currentUser));
    renderNotificationsPopup();
    if (!isDndActive() && appSettings.newMessageSound && !appSettings.muteAllSounds) {
      playNotificationSound("message");
    }
    if (profileViewModal?.classList.contains("active") && profileViewTargetUser?.userId === request.fromUserId) {
      updateProfileFriendButton();
    }
    if (activeSocialView && dmGlobalUserResults.length > 0) {
      renderDmConversationList();
    }
  });

  socket.on("friend-request-sent", ({ toUserId } = {}) => {
    if (!currentUser?.userId || !toUserId) return;
    const prevSent = Array.isArray(currentUser.sentFriendRequests)
      ? currentUser.sentFriendRequests
      : [];
    if (!prevSent.includes(toUserId)) {
      currentUser.sentFriendRequests = [...prevSent, toUserId];
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
    }
    if (profileViewModal?.classList.contains("active") && profileViewTargetUser?.userId === toUserId) {
      updateProfileFriendButton();
    }
    if (activeSocialView && dmGlobalUserResults.length > 0) {
      renderDmConversationList();
    }
  });

  socket.on("friend-request-accepted", (payload = {}) => {
    if (!currentUser?.userId) return;
    const { byUserId, byName, fromUserId, fromName } = payload;
    const isSender = currentUser.userId === fromUserId;
    const otherId = isSender ? byUserId : fromUserId;
    const otherName = isSender ? byName : fromName;
    if (!otherId) return;

    const prevFriends = Array.isArray(currentUser.friends) ? currentUser.friends : [];
    if (!prevFriends.includes(otherId)) {
      currentUser.friends = [...prevFriends, otherId];
    }
    currentUser.sentFriendRequests = (currentUser.sentFriendRequests || []).filter(
      (id) => id !== otherId
    );
    currentUser.friendRequests = (currentUser.friendRequests || []).filter(
      (r) => r.fromUserId !== otherId
    );
    localStorage.setItem("jamming_user", JSON.stringify(currentUser));
    renderNotificationsPopup();
    if (profileViewModal?.classList.contains("active") && profileViewTargetUser?.userId === otherId) {
      updateProfileFriendButton();
    }
    if (isSender) {
      showGlobalToast(`${otherName || "Partner"} accepted your friend request!`);
    }
    if (activeSocialView) {
      loadDmConversations();
    }
  });

  socket.on("friend-request-declined", ({ byUserId, fromUserId } = {}) => {
    if (!currentUser?.userId) return;
    const otherId = currentUser.userId === fromUserId ? byUserId : fromUserId;
    if (!otherId) return;
    currentUser.sentFriendRequests = (currentUser.sentFriendRequests || []).filter(
      (id) => id !== otherId
    );
    currentUser.friendRequests = (currentUser.friendRequests || []).filter(
      (r) => r.fromUserId !== otherId
    );
    localStorage.setItem("jamming_user", JSON.stringify(currentUser));
    renderNotificationsPopup();
    if (profileViewModal?.classList.contains("active") && profileViewTargetUser?.userId === otherId) {
      updateProfileFriendButton();
    }
    if (activeSocialView && dmGlobalUserResults.length > 0) {
      renderDmConversationList();
    }
  });

  let copyRoomCodeTimer = null;
  function copyTextWithFallback(text) {
    const val = String(text || "");
    if (!val) return Promise.resolve(false);
    if (navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(val).then(
        () => true,
        () => {
          try {
            const ta = document.createElement("textarea");
            ta.value = val;
            ta.setAttribute("readonly", "");
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand("copy");
            ta.remove();
            return ok;
          } catch (_) {
            return false;
          }
        }
      );
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = val;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return Promise.resolve(ok);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  activeRoomBadge?.addEventListener("click", () => {
    if (!activeRoomCode) return;
    copyTextWithFallback(activeRoomCode);
    activeRoomBadge.classList.add("is-copied");
    clearTimeout(copyRoomCodeTimer);
    copyRoomCodeTimer = setTimeout(() => {
      activeRoomBadge?.classList.remove("is-copied");
    }, 1500);
  });

  async function fetchExistingRooms() {
    if (!currentUser?.userId || !existingRoomsWrapper || !existingRoomsList) return;
    try {
      const res = await fetch(`/api/rooms/mine/${encodeURIComponent(currentUser.userId)}`, {
        credentials: "same-origin",
      });
      if (!res.ok) return;
      const rooms = await res.json();
      if (!Array.isArray(rooms) || rooms.length === 0) {
        existingRoomsWrapper.style.display = "none";
        return;
      }
      existingRoomsWrapper.style.display = "block";
      existingRoomsList.innerHTML = rooms
        .map((r) => {
          const safeCode = escapeHtml(r.roomCode);
          const safeName = escapeHtml(String(r.roomName || "").trim() || `Room ${r.roomCode}`);
          return `
          <div class="existing-room-item">
            <div class="existing-room-info">
              <span class="existing-room-name">${safeName}</span>
              <span class="existing-room-code">${safeCode}</span>
            </div>
            <div class="existing-room-actions">
              <button type="button" class="rejoin-room-btn" data-code="${safeCode}">Rejoin</button>
              <button type="button" class="delete-room-btn" data-code="${safeCode}" title="Delete Room">&times;</button>
            </div>
          </div>`;
        })
        .join("");

      existingRoomsList.querySelectorAll(".rejoin-room-btn").forEach((btn) => {
        btn.addEventListener("click", () => joinRoomByCode(btn.dataset.code, createErrorMsg));
      });

      existingRoomsList.querySelectorAll(".delete-room-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          btn.disabled = true;
          if (createErrorMsg) createErrorMsg.textContent = "";
          try {
            const delRes = await fetch(
              `/api/rooms/${encodeURIComponent(btn.dataset.code)}?userId=${encodeURIComponent(currentUser.userId)}`,
              { method: "DELETE", credentials: "same-origin" }
            );
            if (!delRes.ok) {
              const errData = await delRes.json().catch(() => ({}));
              if (createErrorMsg) createErrorMsg.textContent = errData.error || "Could not delete room.";
              return;
            }
            fetchExistingRooms();
          } catch (_) {
            if (createErrorMsg) createErrorMsg.textContent = "Server unreachable.";
          } finally {
            btn.disabled = false;
          }
        });
      });
    } catch (_) {
      existingRoomsWrapper.style.display = "none";
    }
  }

  document.querySelectorAll(".box-1, .box-2").forEach((card) => {
    card.addEventListener("pointermove", (e) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty("--mouse-x", `${e.clientX - rect.left}px`);
      card.style.setProperty("--mouse-y", `${e.clientY - rect.top}px`);
    });
  });

  createRoomBtn?.addEventListener("click", () => {
    if (!currentUser) return loginSection?.classList.add("active");
    if (createErrorMsg) createErrorMsg.textContent = "";
    selectedRoomType = "temporary";
    roomTypeCards.forEach((c) => {
      c.classList.toggle("active", (c.dataset.type || "temporary") === "temporary");
    });
    if (createRoomNameInput) createRoomNameInput.value = "";
    fetchExistingRooms();
    createModal?.classList.add("active");
    setTimeout(() => createRoomNameInput?.focus(), 60);
  });

  closeCreateBtn?.addEventListener("click", () => {
    createModal?.classList.remove("active");
  });

  createModal?.addEventListener("click", (e) => {
    if (e.target === createModal) createModal.classList.remove("active");
  });

  async function createRoomWithType(roomType, roomName = "") {
    if (!currentUser || isCreatingRoom) return;
    isCreatingRoom = true;
    if (createErrorMsg) createErrorMsg.textContent = "";
    roomTypeCards.forEach((c) => {
      c.disabled = true;
    });
    if (createRoomSubmitBtn) createRoomSubmitBtn.disabled = true;
    try {
      await withAppLoader("CREATING WATCH ROOM...", async () => {
        const res = await fetch("/api/rooms", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userId: currentUser.userId,
            fullName: currentUser.fullName,
            profilePic: currentUser.profilePic,
            roomType: roomType === "permanent" ? "permanent" : "temporary",
            roomName: String(roomName || "").trim().slice(0, 60),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (createErrorMsg) createErrorMsg.textContent = data.error || "Unable to create room.";
          return;
        }
        await enterRoom(data);
        emitSpotifyStatusToRoom();
      });
    } catch (_) {
      if (createErrorMsg) createErrorMsg.textContent = "Server unreachable. Please try again.";
    } finally {
      isCreatingRoom = false;
      roomTypeCards.forEach((c) => {
        c.disabled = false;
      });
      if (createRoomSubmitBtn) createRoomSubmitBtn.disabled = false;
    }
  }

  roomTypeCards.forEach((card) => {
    card.addEventListener("click", () => {
      if (isCreatingRoom) return;
      selectedRoomType = card.dataset.type === "permanent" ? "permanent" : "temporary";
      roomTypeCards.forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
    });
  });

  createRoomSubmitBtn?.addEventListener("click", () => {
    createRoomWithType(selectedRoomType, createRoomNameInput?.value || "");
  });

  createRoomNameInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      createRoomWithType(selectedRoomType, createRoomNameInput.value || "");
    }
  });

  // Renewed Active Rooms Discovery & Host Approval Flow
  async function joinRoomByCode(code, errorEl = joinErrorMsg, options = {}) {
    const { shouldAbort, onError } = options;
    if (!currentUser) return false;
    if (errorEl) errorEl.textContent = "";
    try {
      return await withAppLoader("JOINING ROOM...", async () => {
        const res = await fetch("/api/rooms/join", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomCode: code,
            userId: currentUser.userId,
            fullName: currentUser.fullName,
            profilePic: currentUser.profilePic,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (shouldAbort?.()) return false;
        if (!res.ok) {
          const errMsg = data.error || "Unable to join room.";
          if (errorEl) errorEl.textContent = errMsg;
          onError?.(errMsg);
          return false;
        }
        await enterRoom(data);
        emitSpotifyStatusToRoom();
        return true;
      });
    } catch (_) {
      if (shouldAbort?.()) return false;
      const errMsg = "Server unreachable. Please try again.";
      if (errorEl) errorEl.textContent = errMsg;
      onError?.(errMsg);
      return false;
    }
  }

  function formatActiveRoomPlatformLabel(room) {
    const meta = room?.mediaMeta && typeof room.mediaMeta === "object" ? room.mediaMeta : {};
    const source = String(meta.source || "").trim();
    if (source) return source;
    const mt = String(meta.mediaType || "").toLowerCase();
    if (mt === "local") return "Local";
    return meta.hasMedia ? "Stream" : "Idle";
  }

  function renderActiveRoomsGrid(rooms = []) {
    if (!joinRoomsGrid || !joinRoomsEmpty) return;
    const list = Array.isArray(rooms) ? rooms : [];
    if (joinRoomsCount) joinRoomsCount.textContent = String(list.length);
    if (list.length === 0) {
      joinRoomsGrid.innerHTML = "";
      joinRoomsEmpty.textContent = joinRoomSearchInput?.value.trim()
        ? "No active rooms match your search."
        : "No active rooms right now. Create a room or try refreshing.";
      joinRoomsEmpty.hidden = false;
      return;
    }
    joinRoomsEmpty.hidden = true;
    const lockIconSvg =
      '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>';
    joinRoomsGrid.innerHTML = list
      .map((room) => {
        const publicId = String(room.publicId || "").trim();
        if (!publicId) return "";
        const safePublicId = escapeHtml(publicId);
        const safeName = escapeHtml(String(room.name || "").trim() || "Watch Room");
        const hostObj = room.host && typeof room.host === "object" ? room.host : {};
        const hostName = String(hostObj.name || "Jammer");
        const safeHostName = escapeHtml(hostName);
        const hostAvatar = resolveAssetSrc(hostObj.avatar, "img/dev.jpg");
        const count = Number(room.activeCount) || 1;
        const maxCount = Number(room.maxUsers) || 50;
        const meta = room.mediaMeta && typeof room.mediaMeta === "object" ? room.mediaMeta : {};
        const hasMedia = Boolean(meta.hasMedia);
        const isPlaying = Boolean(meta.isPlaying && hasMedia);
        const studyingCount = Math.max(0, Number(room.studyingCount) || 0);
        const isStudying = Boolean(room.isStudying || studyingCount > 0);
        const showStudyingState = isStudying && (!hasMedia || !isPlaying);
        const studyIconSvg =
          '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 5.5c2.2-1 4.6-1 6.8-.2 1.2.4 2.2 1.1 3.2 2 1-.9 2-1.6 3.2-2 2.2-.8 4.6-.8 6.8.2v12.8c-2.2-1-4.6-1-6.8-.2-1.2.4-2.2 1.1-3.2 2-1-.9-2-1.6-3.2-2-2.2-.8-4.6-.8-6.8.2V5.5z"></path><path d="M12 7.3v12.8"></path></svg>';
        const metaType = String(meta.mediaType || "").toLowerCase();
        const isVerticalPoster = metaType === "movie" || metaType === "series";
        const platformLabel = formatActiveRoomPlatformLabel(room);
        const rawStudyLabel = String(room.studyLabel || "").trim();
        const stateLabel = showStudyingState
          ? "Studying"
          : !hasMedia
          ? "Idle"
          : isPlaying
          ? "Playing"
          : "Paused";
        const rawCandidateTitle = String(meta.title || "").trim();
        const looksRaw =
          !rawCandidateTitle ||
          /^https?:\/\//i.test(rawCandidateTitle) ||
          /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(rawCandidateTitle) ||
          /^\/api\/media\/proxy/i.test(rawCandidateTitle);
        const mediaTitleText = showStudyingState
          ? rawStudyLabel && rawStudyLabel.toLowerCase() !== "studying"
            ? rawStudyLabel
            : studyingCount > 1
            ? `${studyingCount} studying`
            : "Studying"
          : hasMedia
          ? looksRaw
            ? isVerticalPoster
              ? "Watching Movie"
              : "Playing Video"
            : rawCandidateTitle
          : "Waiting for media...";
        const safeThumb = sanitizeMediaHttpUrl(meta.poster || "");
        const posterClass = isVerticalPoster ? " is-poster" : "";
        const fallbackIconSvg = isVerticalPoster
          ? '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="7" y1="4" x2="7" y2="20"/><line x1="17" y1="4" x2="17" y2="20"/><line x1="3" y1="12" x2="21" y2="12"/></svg>'
          : '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><polygon points="8,5.5 19,12 8,18.5"/></svg>';
        const mediaVisualHtml = showStudyingState
          ? `<span class="join-room-media-fallback join-room-study-icon" aria-hidden="true">${studyIconSvg}</span>`
          : safeThumb
          ? `<img class="join-room-media-thumb${posterClass}" src="${escapeHtml(safeThumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" /><span class="join-room-media-fallback${posterClass}" hidden aria-hidden="true">${fallbackIconSvg}</span>`
          : `<span class="join-room-media-fallback${posterClass}" aria-hidden="true">${fallbackIconSvg}</span>`;
        const sourceTagHtml =
          !showStudyingState && hasMedia && platformLabel && platformLabel !== "Idle"
            ? `<span class="join-room-media-source">${escapeHtml(platformLabel)}</span>`
            : showStudyingState && studyingCount > 1
            ? `<span class="join-room-media-source">${studyingCount} active</span>`
            : "";
        const isPending = pendingJoinRequestPublicIds.has(publicId);
        const isMember = Boolean(room.isMember);
        const isLocked = room.isLocked !== false;
        const unlockIconSvg =
          '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2.5"></rect><path d="M8 11V7a4 4 0 0 1 7.6-1.7"></path></svg>';

        let actionsHtml = "";
        if (isMember) {
          actionsHtml = `<button type="button" class="join-room-action-btn is-rejoin" data-join-action="rejoin" data-room-public-id="${safePublicId}">Rejoin</button>`;
        } else if (!isLocked) {
          actionsHtml = `<button type="button" class="join-room-action-btn" data-join-action="join" data-room-public-id="${safePublicId}">Join</button>`;
        } else if (isPending) {
          actionsHtml = `
            <button type="button" class="join-room-action-btn is-secondary" disabled>Pending...</button>
            <button type="button" class="join-room-action-btn is-secondary" data-join-action="cancel" data-room-public-id="${safePublicId}">Cancel</button>
          `;
        } else {
          actionsHtml = `<button type="button" class="join-room-action-btn" data-join-action="request" data-room-public-id="${safePublicId}">Request</button>`;
        }

        const lockBadgeHtml = isLocked
          ? `<span class="join-room-code-pill join-room-locked-pill" aria-label="Locked room">${lockIconSvg}<span>Locked</span></span>`
          : `<span class="join-room-code-pill join-room-unlocked-pill" aria-label="Open room">${unlockIconSvg}<span>Open</span></span>`;

        return `
          <div class="join-room-card${isPending ? " is-pending" : ""}" role="listitem" data-room-public-id="${safePublicId}">
            <div class="join-room-card-top">
              <div class="join-room-card-name" title="${safeName}">${safeName}</div>
              ${lockBadgeHtml}
            </div>
            <div class="join-room-media-box">
              ${mediaVisualHtml}
              <div class="join-room-media-info">
                <div class="join-room-media-meta">
                  <span class="join-room-live-dot${showStudyingState ? " is-studying" : isPlaying ? " is-playing" : ""}" aria-hidden="true"></span>
                  <span class="join-room-state-label">${escapeHtml(stateLabel)}</span>
                  ${sourceTagHtml}
                </div>
                <div class="join-room-media-title" title="${escapeHtml(mediaTitleText)}">${escapeHtml(mediaTitleText)}</div>
              </div>
            </div>
            <div class="join-room-card-bottom">
              <div class="join-room-host-wrap">
                <img class="join-room-host-avatar" src="${escapeHtml(hostAvatar)}" alt="" />
                <div class="join-room-host-meta">
                  <span class="join-room-host-name">${safeHostName}</span>
                  <span class="join-room-count-text">${count}/${maxCount} active</span>
                </div>
              </div>
              <div class="join-room-card-actions">${actionsHtml}</div>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function filterAndRenderCachedActiveRooms() {
    const q = String(joinRoomSearchInput?.value || "").trim().toLowerCase();
    if (!q) {
      renderActiveRoomsGrid(activeRoomsList);
      return;
    }
    const filtered = activeRoomsList.filter((r) => {
      const nameMatch = String(r.name || "").toLowerCase().includes(q);
      const hostMatch = String(r.host?.name || "").toLowerCase().includes(q);
      return nameMatch || hostMatch;
    });
    renderActiveRoomsGrid(filtered);
  }

  async function fetchActiveRooms(query = "") {
    if (!currentUser) return;
    const seq = ++activeRoomsFetchSeq;
    const cleanQ = String(query || "").trim();
    if (joinRoomsEmpty && activeRoomsList.length === 0) {
      joinRoomsEmpty.textContent = "Loading active rooms...";
      joinRoomsEmpty.hidden = false;
    }
    try {
      const url = cleanQ
        ? `/api/rooms/active?q=${encodeURIComponent(cleanQ)}`
        : "/api/rooms/active";
      const res = await fetch(url, { credentials: "include", cache: "no-store" });
      if (seq !== activeRoomsFetchSeq) return;
      if (!res.ok) {
        if (joinErrorMsg) joinErrorMsg.textContent = "Could not load active rooms.";
        renderActiveRoomsGrid([]);
        return;
      }
      const data = await res.json().catch(() => []);
      if (seq !== activeRoomsFetchSeq) return;
      const rooms = Array.isArray(data) ? data : [];
      if (!cleanQ) {
        activeRoomsList = rooms;
      }
      renderActiveRoomsGrid(rooms);
    } catch (_) {
      if (seq !== activeRoomsFetchSeq) return;
      if (joinErrorMsg) joinErrorMsg.textContent = "Server unreachable. Please try again.";
      renderActiveRoomsGrid([]);
    }
  }

  function renderHostJoinRequestsStack() {
    if (!roomJoinRequestsStack) return;
    const isHost = Boolean(
      activeRoomCode && currentRoomState?.ownerId && currentUser?.userId === currentRoomState.ownerId
    );
    if (!isHost || hostPendingJoinRequests.size === 0) {
      roomJoinRequestsStack.innerHTML = "";
      roomJoinRequestsStack.hidden = true;
      return;
    }
    const items = Array.from(hostPendingJoinRequests.values()).filter(
      (req) => req.roomCode === activeRoomCode
    );
    if (items.length === 0) {
      roomJoinRequestsStack.innerHTML = "";
      roomJoinRequestsStack.hidden = true;
      return;
    }
    roomJoinRequestsStack.hidden = false;
    roomJoinRequestsStack.innerHTML = items
      .map((req) => {
        const safeCode = escapeHtml(req.roomCode);
        const safeUid = escapeHtml(req.userId);
        const safeName = escapeHtml(req.fullName || "Jammer");
        const safeAvatar = escapeHtml(resolveAssetSrc(req.profilePic, "img/dev.jpg"));
        return `
          <div class="room-join-req-card" data-req-room="${safeCode}" data-req-user="${safeUid}">
            <div class="room-join-req-top">
              <img class="room-join-req-avatar" src="${safeAvatar}" alt="" />
              <div class="room-join-req-text">
                <span class="room-join-req-name">${safeName}</span>
                <span class="room-join-req-sub">wants to join your room</span>
              </div>
            </div>
            <div class="room-join-req-actions">
              <button type="button" class="room-join-req-btn is-decline" data-req-action="decline" data-req-room="${safeCode}" data-req-user="${safeUid}">Decline</button>
              <button type="button" class="room-join-req-btn is-accept" data-req-action="accept" data-req-room="${safeCode}" data-req-user="${safeUid}">Accept</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function setJoinCodePanelOpen(isOpen, { focusInput = false, resetValue = false } = {}) {
    if (!joinRoomsCodePanel) return;
    const open = Boolean(isOpen);
    joinRoomsBarSlot?.classList.toggle("is-code-mode", open);
    joinRoomsCodePanel.classList.toggle("is-open", open);
    joinRoomsCodePanel.setAttribute("aria-hidden", open ? "false" : "true");
    joinRoomsCodePanel.inert = !open;
    if (joinRoomsSearchBar) {
      joinRoomsSearchBar.setAttribute("aria-hidden", open ? "true" : "false");
      joinRoomsSearchBar.inert = open;
    }
    if (joinRoomsEnterCodeBtn) {
      joinRoomsEnterCodeBtn.setAttribute("aria-expanded", open ? "true" : "false");
      joinRoomsEnterCodeBtn.classList.toggle("is-active", open);
    }
    if (resetValue && joinRoomCodeInput) {
      joinRoomCodeInput.value = "";
    }
    if (joinRoomCodeError && (!open || resetValue)) {
      joinRoomCodeError.textContent = "";
    }
    if (open && focusInput) {
      setTimeout(() => joinRoomCodeInput?.focus(), 40);
    }
  }

  function closeJoinModal() {
    clearTimeout(activeRoomsSearchTimer);
    setJoinCodePanelOpen(false, { resetValue: true });
    joinModal?.classList.remove("active");
  }

  function requestJoinActiveRoom(publicId) {
    const cleanPublicId = String(publicId || "").trim();
    if (!cleanPublicId || !currentUser) return;
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    socket.emit("room-join-request", { publicId: cleanPublicId }, async (ack) => {
      if (!ack?.ok) {
        if (joinErrorMsg) joinErrorMsg.textContent = ack?.error || "Unable to send join request.";
        return;
      }
      if (ack.status === "approved" && ack.room) {
        pendingJoinRequestPublicIds.delete(cleanPublicId);
        closeJoinModal();
        await enterRoom(ack.room);
        emitSpotifyStatusToRoom();
        return;
      }
      if (ack.status === "pending") {
        pendingJoinRequestPublicIds.add(cleanPublicId);
        filterAndRenderCachedActiveRooms();
      }
    });
  }

  openJoinModalBtn?.addEventListener("click", () => {
    if (!currentUser) return loginSection?.classList.add("active");
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    if (joinRoomSearchInput) joinRoomSearchInput.value = "";
    if (joinRoomSearchClearBtn) joinRoomSearchClearBtn.hidden = true;
    setJoinCodePanelOpen(false, { resetValue: true });
    joinModal?.classList.add("active");
    fetchActiveRooms("");
    setTimeout(() => joinRoomSearchInput?.focus(), 60);
  });

  joinRoomsEnterCodeBtn?.addEventListener("click", () => {
    const nextOpen = !joinRoomsCodePanel?.classList.contains("is-open");
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    setJoinCodePanelOpen(nextOpen, { focusInput: nextOpen, resetValue: !nextOpen });
  });

  joinRoomCodeCancelBtn?.addEventListener("click", () => {
    setJoinCodePanelOpen(false, { resetValue: true });
    joinRoomsEnterCodeBtn?.focus();
  });

  joinRoomCodeInput?.addEventListener("input", () => {
    if (joinRoomCodeError) joinRoomCodeError.textContent = "";
  });

  joinRoomsCodePanel?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isJoiningByCodeInput || !currentUser) return;
    const rawCode = String(joinRoomCodeInput?.value || "").trim();
    if (!rawCode) {
      if (joinRoomCodeError) joinRoomCodeError.textContent = "Please enter a room code.";
      joinRoomCodeInput?.focus();
      return;
    }
    if (joinRoomCodeError) joinRoomCodeError.textContent = "";
    isJoiningByCodeInput = true;
    if (joinRoomCodeSubmitBtn) joinRoomCodeSubmitBtn.disabled = true;
    try {
      const res = await fetch("/api/rooms/join-by-code", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: rawCode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (joinRoomCodeError) {
          joinRoomCodeError.textContent = data?.error || "Invalid room code.";
        }
        joinRoomCodeInput?.focus();
        joinRoomCodeInput?.select();
        return;
      }
      setJoinCodePanelOpen(false, { resetValue: true });
      closeJoinModal();
      await enterRoom(data);
      emitSpotifyStatusToRoom();
    } catch (_) {
      if (joinRoomCodeError) {
        joinRoomCodeError.textContent = "Server unreachable. Please try again.";
      }
      joinRoomCodeInput?.focus();
    } finally {
      isJoiningByCodeInput = false;
      if (joinRoomCodeSubmitBtn) joinRoomCodeSubmitBtn.disabled = false;
    }
  });

  closeJoinBtn?.addEventListener("click", closeJoinModal);

  joinModal?.addEventListener("click", (e) => {
    if (e.target === joinModal) closeJoinModal();
  });

  joinRoomsRefreshBtn?.addEventListener("click", () => {
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    fetchActiveRooms(joinRoomSearchInput?.value || "");
  });

  joinRoomSearchInput?.addEventListener("input", () => {
    const val = joinRoomSearchInput.value;
    if (joinRoomSearchClearBtn) joinRoomSearchClearBtn.hidden = !val;
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    filterAndRenderCachedActiveRooms();
    clearTimeout(activeRoomsSearchTimer);
    activeRoomsSearchTimer = setTimeout(() => {
      fetchActiveRooms(val);
    }, 220);
  });

  joinRoomSearchClearBtn?.addEventListener("click", () => {
    if (joinRoomSearchInput) joinRoomSearchInput.value = "";
    joinRoomSearchClearBtn.hidden = true;
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    clearTimeout(activeRoomsSearchTimer);
    fetchActiveRooms("");
    joinRoomSearchInput?.focus();
  });

  joinRoomsGrid?.addEventListener(
    "error",
    (e) => {
      const img = e.target;
      if (img instanceof HTMLImageElement && img.classList.contains("join-room-media-thumb")) {
        img.hidden = true;
        const fallback = img.nextElementSibling;
        if (fallback?.classList?.contains("join-room-media-fallback")) {
          fallback.hidden = false;
        }
      }
    },
    true
  );

  joinRoomsGrid?.addEventListener("click", (e) => {
    const cancelBtn = e.target.closest('[data-join-action="cancel"]');
    if (cancelBtn) {
      e.stopPropagation();
      const publicId = cancelBtn.dataset.roomPublicId || "";
      if (!publicId) return;
      socket.emit("room-join-cancel", { publicId });
      pendingJoinRequestPublicIds.delete(publicId);
      if (joinErrorMsg) joinErrorMsg.textContent = "";
      filterAndRenderCachedActiveRooms();
      return;
    }

    const card = e.target.closest(".join-room-card");
    const publicId = card?.dataset?.roomPublicId || "";
    if (!publicId) return;
    if (pendingJoinRequestPublicIds.has(publicId)) return;
    requestJoinActiveRoom(publicId);
  });

  roomJoinRequestsStack?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-req-action]");
    if (!btn) return;
    const action = btn.dataset.reqAction;
    const roomCode = btn.dataset.reqRoom || "";
    const requesterUserId = btn.dataset.reqUser || "";
    if (!roomCode || !requesterUserId || (action !== "accept" && action !== "decline")) return;
    const key = `${roomCode}:${requesterUserId}`;
    hostPendingJoinRequests.delete(key);
    renderHostJoinRequestsStack();
    socket.emit("room-join-respond", { roomCode, requesterUserId, action }, (ack) => {
      if (!ack?.ok && ack?.error) {
        showGlobalToast(ack.error, 3500);
      }
    });
  });

  socket.on("room-join-request-received", ({ roomCode, requester } = {}) => {
    if (!roomCode || !requester?.userId) return;
    if (!activeRoomCode || activeRoomCode !== roomCode) return;
    if (!currentRoomState?.ownerId || currentRoomState.ownerId !== currentUser?.userId) return;
    const key = `${roomCode}:${requester.userId}`;
    hostPendingJoinRequests.set(key, {
      roomCode,
      userId: requester.userId,
      fullName: requester.fullName || "Jammer",
      profilePic: requester.profilePic || "img/dev.jpg",
    });
    renderHostJoinRequestsStack();
    if (!isDndActive() && appSettings.newMessageSound && !appSettings.muteAllSounds) {
      playNotificationSound("message");
    }
  });

  socket.on("room-join-request-cancelled", ({ roomCode, requesterUserId } = {}) => {
    if (!roomCode || !requesterUserId) return;
    const key = `${roomCode}:${requesterUserId}`;
    if (hostPendingJoinRequests.delete(key)) {
      renderHostJoinRequestsStack();
    }
  });

  socket.on("room-join-approved", async ({ publicId, roomCode, room } = {}) => {
    if (publicId) pendingJoinRequestPublicIds.delete(publicId);
    if (roomCode) pendingJoinRequestCodes.delete(roomCode);
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    closeJoinModal();
    closeProfileViewModal();
    closeSocialFriendProfileModal();
    if (room?.roomCode) {
      await enterRoom(room);
      emitSpotifyStatusToRoom();
    }
  });

  socket.on("room-join-declined", ({ publicId, roomCode, roomName, reason } = {}) => {
    if (publicId) pendingJoinRequestPublicIds.delete(publicId);
    if (roomCode) pendingJoinRequestCodes.delete(roomCode);
    const msg = reason || `Your request to join ${roomName || "the room"} was declined.`;
    if (joinModal?.classList.contains("active")) {
      if (joinErrorMsg) joinErrorMsg.textContent = msg;
      filterAndRenderCachedActiveRooms();
    }
    if (profileViewModal?.classList.contains("active")) populateProfileViewModal();
    if (socialFriendProfileModal && !socialFriendProfileModal.hidden) renderSocialFriendProfileCard();
    showGlobalToast(msg, 4000);
  });

  leaveRoomBtn?.addEventListener("click", () => {
    partnerSpotifyTrack = null;
    renderSpotifyPresenceIndicators();
    resetRoomView(true, true);
    navigateTo("/");
  });

  socket.on("active-rooms-updated", ({ publicId, isLocked } = {}) => {
    if (!publicId || typeof isLocked !== "boolean") return;
    let changed = false;
    activeRoomsList = activeRoomsList.map((r) => {
      if (r?.publicId === publicId) {
        changed = true;
        return { ...r, isLocked };
      }
      return r;
    });
    if (changed) filterAndRenderCachedActiveRooms();
  });

  socket.on("room-updated", (room) => {
    if (!activeRoomCode || room?.roomCode !== activeRoomCode) return;
    updateParticipantsBar(room);
    if (typeof syncRoomHubFromRoomState === "function") syncRoomHubFromRoomState(room);
    if (!partnerUserId) partnerSpotifyTrack = null;
    renderSpotifyPresenceIndicators();
    emitSpotifyStatusToRoom();
    if (needsCallResync && hasLocalCallActive() && currentUser) {
      needsCallResync = false;
      socket.emit("webrtc-call-start", {
        roomCode: activeRoomCode,
        from: currentUser.userId,
        fromSocketId: socket.id,
      });
    }
  });

  // =========================================================================
  // 4. REAL-TIME CHAT, GIFS & HOVER REPLIES
  // =========================================================================
  let gifLoadSeq = 0;
  async function loadGifs(query = "") {
    if (!gifGrid) return;
    const seq = ++gifLoadSeq;
    gifGrid.innerHTML = `<div style="grid-column:span 2;text-align:center;font-size:11px;opacity:0.7;padding:12px;">Loading GIFs...</div>`;
    try {
      const res = await fetch(`/api/gifs?q=${encodeURIComponent(query)}`, {
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => null);
      if (seq !== gifLoadSeq) return;
      if (!res.ok) {
        const msg = data?.error || "GIF search is currently unavailable.";
        gifGrid.innerHTML = `<div style="grid-column:span 2;text-align:center;font-size:11px;opacity:0.75;padding:12px;">${escapeHtml(msg)}</div>`;
        return;
      }

      const items = Array.isArray(data) ? data : [];
      const validItems = items.filter((item) => sanitizeSafeUrl(item.url) && sanitizeSafeUrl(item.preview));
      if (validItems.length === 0) {
        gifGrid.innerHTML = `<div style="grid-column:span 2;text-align:center;font-size:11px;opacity:0.7;padding:12px;">No GIFs found</div>`;
        return;
      }

      gifGrid.innerHTML = validItems
        .map(
          (item) => `
          <button type="button" class="gif-thumb-btn" data-full="${escapeHtml(sanitizeSafeUrl(item.url))}">
            <img src="${escapeHtml(sanitizeSafeUrl(item.preview))}" alt="${escapeHtml(item.title)}" loading="lazy" />
          </button>`
        )
        .join("");

      gifGrid.querySelectorAll(".gif-thumb-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          sendChatMessage("", btn.dataset.full);
          gifPopover?.classList.remove("show");
        });
      });
    } catch (_) {
      if (seq !== gifLoadSeq) return;
      gifGrid.innerHTML = `<div style="grid-column:span 2;text-align:center;font-size:11px;opacity:0.7;padding:12px;">Could not load GIFs</div>`;
    }
  }

  let gifSearchTimer = null;
  gifToggleBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = !gifPopover?.classList.contains("show");
    gifPopover?.classList.toggle("show");
    if (willOpen) {
      if (gifSearchInput) {
        gifSearchInput.value = "";
        gifSearchInput.focus();
      }
      loadGifs("");
    }
  });

  gifSearchInput?.addEventListener("input", (e) => {
    clearTimeout(gifSearchTimer);
    gifSearchTimer = setTimeout(() => {
      loadGifs(e.target.value.trim());
    }, 300);
  });

  gifPopover?.addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", () => {
    gifPopover?.classList.remove("show");
  });

  function setReplyTarget(msg) {
    const isMine = currentUser && msg.senderId === currentUser.userId;
    const authorName = msg.senderName || "Jammer";
    replyingTo = {
      messageId: msg._id || "",
      senderName: authorName,
      text: msg.gif ? "GIF" : msg.text,
      gif: msg.gif || "",
    };
    if (replyPreviewAuthor) {
      replyPreviewAuthor.textContent = `Replying to ${isMine ? "You" : authorName}`;
    }
    if (replyPreviewSnippet) replyPreviewSnippet.textContent = replyingTo.text;
    replyPreviewBar?.classList.add("show");
    chatInput?.focus();
  }

  function clearReplyTarget() {
    replyingTo = null;
    replyPreviewBar?.classList.remove("show");
  }

  cancelReplyBtn?.addEventListener("click", clearReplyTarget);

  function formatTimestamp(ts) {
    const d = ts ? new Date(ts) : new Date();
    return d.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: !appSettings.use24hClock,
    });
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeSafeUrl(raw) {
    if (typeof raw !== "string" || !raw.trim()) return "";
    try {
      const parsed = new URL(raw.trim(), window.location.origin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
      return "";
    } catch {
      return "";
    }
  }

  function appendMessage(msg) {
    if (!messagesContainer || !msg) return;
    if (msg._id) {
      if (renderedMessageIds.has(msg._id)) return;
      renderedMessageIds.add(msg._id);
    }

    const isMine = currentUser && msg.senderId === currentUser.userId;
    const msgLookupKey = msg._id ? String(msg._id) : `local-${++roomMsgClientSeq}`;
    renderedRoomMessages.set(msgLookupKey, msg);

    const row = document.createElement("div");
    row.className = `msg-row ${isMine ? "mine" : "theirs"}`;
    row.dataset.msgId = msgLookupKey;

    const replyBtn = `<button type="button" class="reply-hover-btn" title="Reply">↩</button>`;

    const authorHtml = !isMine
      ? `<div class="msg-meta">${escapeHtml(msg.senderName || "Jammer")}</div>`
      : "";

    const replyHtml =
      msg.replyTo && (msg.replyTo.text || msg.replyTo.gif)
        ? `<div class="msg-quoted-box">
            <div class="msg-quoted-author">${escapeHtml(msg.replyTo.senderName || "Message")}</div>
            <div class="msg-quoted-text">${escapeHtml(msg.replyTo.text || "GIF")}</div>
          </div>`
        : "";

    const safeGif = sanitizeSafeUrl(msg.gif);
    const bodyHtml = safeGif
      ? `<img src="${escapeHtml(safeGif)}" class="msg-gif" alt="GIF" />`
      : `<div>${escapeHtml(msg.text)}</div>`;

    const rawTs = msg.createdAt ? new Date(msg.createdAt).toISOString() : new Date().toISOString();
    const bubbleHtml = `
      <div class="msg-bubble ${isMine ? "mine" : "theirs"}">
        ${authorHtml}
        ${replyHtml}
        ${bodyHtml}
        <div class="msg-footer">
          <span class="msg-time" data-ts="${escapeHtml(rawTs)}">${formatTimestamp(rawTs)}</span>
        </div>
      </div>
    `;

    row.innerHTML = isMine ? `${replyBtn}${bubbleHtml}` : `${bubbleHtml}${replyBtn}`;
    row.querySelector(".reply-hover-btn")?.addEventListener("click", () => setReplyTarget(msg));

    const swipeIcon = document.createElement("span");
    swipeIcon.className = "msg-swipe-reply-icon";
    swipeIcon.setAttribute("aria-hidden", "true");
    swipeIcon.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>';
    row.appendChild(swipeIcon);

    messagesContainer.appendChild(row);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

  const compactReplyMql =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1023.98px)")
      : { matches: false };

  function isCompactReplyViewport() {
    return Boolean(compactReplyMql.matches);
  }

  function bindCompactReplyGestures(container, { rowSelector, bubbleSelector, getMessageByRow, onReply }) {
    if (!container) return;
    const SWIPE_LOCK_DX = 10;
    const SWIPE_LOCK_RATIO = 1.4;
    const SWIPE_TRIGGER_PX = 44;
    const SWIPE_MAX_PX = 56;
    const DOUBLE_TAP_MS = 300;
    const DOUBLE_TAP_MOVE_PX = 12;
    const SWIPE_IGNORE_SEL =
      ".dm-msg-actions, .dm-msg-more-menu, .dm-reaction-pill, .dm-room-invite-btn, .reply-hover-btn";
    const TAP_IGNORE_SEL =
      "a, button, .dm-reaction-pill, .dm-room-invite-btn, .msg-gif, .dm-msg-media, .dm-quoted-box, .msg-quoted-box, .dm-msg-actions, .dm-msg-more-menu, .reply-hover-btn";

    let activeSwipe = null;
    let lastTapBubble = null;
    let lastTapAt = 0;
    let lastTouchDoubleTapAt = 0;

    const releaseSwipeCapture = (swipe) => {
      try {
        if (swipe?.captured && swipe.row?.releasePointerCapture) {
          swipe.row.releasePointerCapture(swipe.pointerId);
        }
      } catch (_) {}
    };

    const resetSwipe = (swipe, shouldTriggerReply) => {
      if (!swipe) return;
      releaseSwipeCapture(swipe);

      if (swipe.locked && swipe.bubble) {
        const bubbleRef = swipe.bubble;
        bubbleRef.style.transition = "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)";
        bubbleRef.style.transform = "translate3d(0, 0, 0)";
        setTimeout(() => {
          if (activeSwipe?.bubble !== bubbleRef) {
            bubbleRef.style.transition = "";
            bubbleRef.style.transform = "";
          }
        }, 240);
      }
      swipe.row?.classList.remove("is-swipe-ready");
      swipe.row?.style.removeProperty("--swipe-progress");

      if (shouldTriggerReply && swipe.locked && swipe.rawDeltaX >= SWIPE_TRIGGER_PX) {
        const msg = getMessageByRow(swipe.row);
        if (msg) {
          try {
            navigator.vibrate?.(12);
          } catch (_) {}
          try {
            window.getSelection?.()?.removeAllRanges?.();
          } catch (_) {}
          onReply(msg);
        }
        lastTapBubble = null;
        lastTapAt = 0;
        return;
      }

      if (
        shouldTriggerReply &&
        !swipe.locked &&
        (swipe.pointerType === "touch" || swipe.pointerType === "pen") &&
        swipe.tapEligible &&
        swipe.tapBubble &&
        swipe.maxMove < DOUBLE_TAP_MOVE_PX
      ) {
        const now = Date.now();
        if (lastTapBubble === swipe.tapBubble && now - lastTapAt <= DOUBLE_TAP_MS) {
          lastTapBubble = null;
          lastTapAt = 0;
          lastTouchDoubleTapAt = now;
          try {
            window.getSelection?.()?.removeAllRanges?.();
          } catch (_) {}
          const msg = getMessageByRow(swipe.row);
          if (msg) onReply(msg);
        } else {
          lastTapBubble = swipe.tapBubble;
          lastTapAt = now;
        }
      } else if (swipe.maxMove >= DOUBLE_TAP_MOVE_PX) {
        lastTapBubble = null;
        lastTapAt = 0;
      }
    };

    container.addEventListener("pointerdown", (e) => {
      if (!isCompactReplyViewport() || e.isPrimary === false) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const target = e.target;
      if (!(target instanceof Element) || target.closest(SWIPE_IGNORE_SEL)) return;
      const row = target.closest(rowSelector);
      const bubble = row?.querySelector(bubbleSelector);
      if (!row || !bubble) return;
      activeSwipe = {
        pointerId: e.pointerId,
        pointerType: e.pointerType || "touch",
        row,
        bubble,
        startX: e.clientX,
        startY: e.clientY,
        rawDeltaX: 0,
        maxMove: 0,
        locked: false,
        aborted: false,
        vibrated: false,
        captured: false,
        tapBubble: target.closest(bubbleSelector),
        tapEligible: !target.closest(TAP_IGNORE_SEL),
      };
    });

    container.addEventListener(
      "pointermove",
      (e) => {
        if (!activeSwipe || activeSwipe.pointerId !== e.pointerId) return;
        if (!isCompactReplyViewport()) {
          const swipe = activeSwipe;
          activeSwipe = null;
          resetSwipe(swipe, false);
          return;
        }
        const deltaX = e.clientX - activeSwipe.startX;
        const deltaY = e.clientY - activeSwipe.startY;
        activeSwipe.maxMove = Math.max(activeSwipe.maxMove, Math.hypot(deltaX, deltaY));
        if (activeSwipe.aborted) return;

        if (!activeSwipe.locked) {
          if (deltaX < -6) {
            activeSwipe.aborted = true;
            return;
          }
          if (Math.abs(deltaY) > 10 && Math.abs(deltaY) * SWIPE_LOCK_RATIO >= Math.max(0, deltaX)) {
            activeSwipe.aborted = true;
            return;
          }
          if (deltaX > SWIPE_LOCK_DX && deltaX > Math.abs(deltaY) * SWIPE_LOCK_RATIO) {
            activeSwipe.locked = true;
            activeSwipe.bubble.style.transition = "none";
            try {
              window.getSelection?.()?.removeAllRanges?.();
            } catch (_) {}
            try {
              activeSwipe.row.setPointerCapture?.(e.pointerId);
              activeSwipe.captured = true;
            } catch (_) {}
          } else {
            return;
          }
        }

        if (e.cancelable) e.preventDefault();
        const rawX = Math.max(0, deltaX);
        activeSwipe.rawDeltaX = rawX;
        const clampedX = Math.min(
          SWIPE_MAX_PX,
          rawX <= SWIPE_TRIGGER_PX ? rawX : SWIPE_TRIGGER_PX + (rawX - SWIPE_TRIGGER_PX) * 0.35
        );
        activeSwipe.bubble.style.transform = `translate3d(${clampedX.toFixed(1)}px, 0, 0)`;

        const progress = Math.min(1, rawX / SWIPE_TRIGGER_PX);
        activeSwipe.row.style.setProperty("--swipe-progress", progress.toFixed(3));
        const pastThreshold = rawX >= SWIPE_TRIGGER_PX;
        activeSwipe.row.classList.toggle("is-swipe-ready", pastThreshold);
        if (pastThreshold && !activeSwipe.vibrated) {
          activeSwipe.vibrated = true;
          try {
            navigator.vibrate?.(12);
          } catch (_) {}
        }
      },
      { passive: false }
    );

    container.addEventListener("pointerup", (e) => {
      if (!activeSwipe || activeSwipe.pointerId !== e.pointerId) return;
      const swipe = activeSwipe;
      activeSwipe = null;
      resetSwipe(swipe, true);
    });

    container.addEventListener("pointercancel", (e) => {
      if (!activeSwipe || activeSwipe.pointerId !== e.pointerId) return;
      const swipe = activeSwipe;
      activeSwipe = null;
      resetSwipe(swipe, false);
    });

    container.addEventListener("mousedown", (e) => {
      if (!isCompactReplyViewport() || e.detail < 2) return;
      const target = e.target;
      if (!(target instanceof Element) || target.closest(TAP_IGNORE_SEL)) return;
      if (target.closest(bubbleSelector)) {
        e.preventDefault();
      }
    });

    container.addEventListener("dblclick", (e) => {
      if (!isCompactReplyViewport()) return;
      if (Date.now() - lastTouchDoubleTapAt < 450) return;
      const target = e.target;
      if (!(target instanceof Element) || target.closest(TAP_IGNORE_SEL)) return;
      const bubble = target.closest(bubbleSelector);
      const row = bubble?.closest(rowSelector);
      if (!bubble || !row) return;
      e.preventDefault();
      try {
        window.getSelection?.()?.removeAllRanges?.();
      } catch (_) {}
      const msg = getMessageByRow(row);
      if (msg) onReply(msg);
    });
  }

  bindCompactReplyGestures(messagesContainer, {
    rowSelector: ".msg-row",
    bubbleSelector: ".msg-bubble",
    getMessageByRow: (row) => renderedRoomMessages.get(row?.dataset?.msgId || "") || null,
    onReply: (msg) => {
      setReplyTarget(msg);
      chatInput?.focus();
    },
  });

  function sendChatMessage(text, gif = "") {
    if (!activeRoomCode || !currentUser) return;
    if (!text && !gif) return;

    socket.emit("send-message", {
      roomCode: activeRoomCode,
      senderId: currentUser.userId,
      senderName: currentUser.fullName,
      text,
      gif,
      replyTo: replyingTo,
    });

    clearReplyTarget();
  }

  chatForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = chatInput?.value.trim() || "";
    if (!text) return;
    sendChatMessage(text);
    if (chatInput) chatInput.value = "";
    clearTimeout(typingTimeout);
    socket.emit("stop-typing", { roomCode: activeRoomCode });
  });

  chatInput?.addEventListener("input", () => {
    if (!activeRoomCode || !currentUser) return;
    socket.emit("typing", { roomCode: activeRoomCode, senderName: currentUser.fullName });
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
      socket.emit("stop-typing", { roomCode: activeRoomCode });
    }, 1200);
  });

  socket.on("receive-message", (msg) => {
    appendMessage(msg);
    if (msg && (!currentUser || msg.senderId !== currentUser.userId)) {
      const dndActive = isDndActive();
      if (!dndActive && appSettings.newMessageSound && !appSettings.muteAllSounds) {
        playNotificationSound("message");
      }
      if (typeof onRoomHubReceiveMessage === "function") onRoomHubReceiveMessage(msg);
    }
  });

  function clearRoomTypingUsers() {
    roomTypingUsers.forEach((entry) => clearTimeout(entry.timer));
    roomTypingUsers.clear();
    if (typingIndicator) typingIndicator.textContent = "";
  }

  function renderRoomTypingIndicator() {
    if (!typingIndicator) return;
    const names = Array.from(roomTypingUsers.values())
      .map((entry) => entry.name)
      .filter(Boolean);
    if (names.length === 0) {
      typingIndicator.textContent = "";
    } else if (names.length === 1) {
      typingIndicator.textContent = `${names[0]} is typing...`;
    } else if (names.length === 2) {
      typingIndicator.textContent = `${names[0]} and ${names[1]} are typing...`;
    } else {
      const rest = names.length - 2;
      typingIndicator.textContent = `${names[0]}, ${names[1]} and ${rest} other${rest === 1 ? "" : "s"} are typing...`;
    }
  }

  socket.on("user-typing", ({ senderId, senderName } = {}) => {
    if (!activeRoomCode) return;
    if (senderId && currentUser?.userId && senderId === currentUser.userId) return;
    const key = senderId || senderName || "unknown";
    const existing = roomTypingUsers.get(key);
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      roomTypingUsers.delete(key);
      renderRoomTypingIndicator();
    }, 3500);
    roomTypingUsers.set(key, { name: senderName || "Someone", timer });
    renderRoomTypingIndicator();
  });

  socket.on("user-stop-typing", ({ senderId } = {}) => {
    if (!activeRoomCode) return;
    if (senderId) {
      const existing = roomTypingUsers.get(senderId);
      if (existing) clearTimeout(existing.timer);
      roomTypingUsers.delete(senderId);
    } else {
      clearRoomTypingUsers();
      return;
    }
    renderRoomTypingIndicator();
  });

  // =========================================================================
  // 5. UNIVERSAL VIDEO EMBED & REAL-TIME SYNC
  // =========================================================================
  function sanitizeMediaHttpUrl(raw) {
    if (typeof raw !== "string") return "";
    let candidate = raw.trim();
    if (!candidate) return "";
    const compact = candidate.replace(/[\u0000-\u0020]+/g, "");
    if (/^(?:javascript|data|vbscript|file|blob|about):/i.test(compact)) {
      return "";
    }
    if (candidate.startsWith("/api/media/proxy?")) {
      try {
        const parsedProxy = new URL(candidate, window.location.origin);
        if (parsedProxy.pathname !== "/api/media/proxy") return "";
        const target = parsedProxy.searchParams.get("url") || "";
        if (!target || !/^https?:\/\//i.test(target)) return "";
        new URL(target);
        return `${parsedProxy.pathname}${parsedProxy.search}`;
      } catch {
        return "";
      }
    }
    const hadProtocol = /^https?:\/\//i.test(candidate);
    if (!hadProtocol) {
      if (/^[a-zA-Z][a-zA-Z\d+\-.]*:(?!\d+(?:[/?#]|$))/.test(compact)) {
        return "";
      }
      if (candidate.startsWith("/") && !candidate.startsWith("//")) {
        return "";
      }
      candidate = candidate.startsWith("//") ? `https:${candidate}` : `https://${candidate}`;
    }
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      if (!parsed.hostname) return "";
      if (!hadProtocol && !parsed.hostname.includes(".") && parsed.hostname !== "localhost") {
        return "";
      }
      return parsed.href;
    } catch {
      return "";
    }
  }

  function setIframeSyncHintVisible(visible) {
    if (!iframeSyncHint && visible && syncControlsBar?.parentElement) {
      const hint = document.createElement("p");
      hint.id = "iframe-sync-hint";
      hint.className = "iframe-sync-hint";
      hint.setAttribute("role", "note");
      hint.textContent = "External embeds require manual play/pause inside the player.";
      syncControlsBar.insertAdjacentElement("afterend", hint);
      iframeSyncHint = hint;
    }
    if (iframeSyncHint) {
      iframeSyncHint.hidden = !visible;
    }
  }

  function buildProxiedMediaUrl(streamUrl, refererUrl = "") {
    const cleanStream = String(streamUrl || "").trim();
    const cleanReferer = String(refererUrl || "").trim();
    return `/api/media/proxy?url=${encodeURIComponent(cleanStream)}&referer=${encodeURIComponent(cleanReferer)}`;
  }

  function unwrapProxyStreamUrl(rawUrl) {
    if (typeof rawUrl !== "string") return "";
    try {
      const parsed = rawUrl.startsWith("/")
        ? new URL(rawUrl, window.location.origin)
        : new URL(rawUrl);
      if (parsed.pathname === "/api/media/proxy") {
        const direct = parsed.searchParams.get("url") || "";
        return sanitizeMediaHttpUrl(direct);
      }
    } catch (_) {}
    return "";
  }

  function parseMediaUrl(rawUrl, forcedType = null) {
    const safeUrl = sanitizeMediaHttpUrl(rawUrl);
    if (!safeUrl) return null;

    let parsedUrl;
    try {
      parsedUrl = safeUrl.startsWith("/api/media/proxy?")
        ? new URL(safeUrl, window.location.origin)
        : new URL(safeUrl);
    } catch {
      return null;
    }

    const url = safeUrl.startsWith("/api/media/proxy?") ? safeUrl : parsedUrl.href;
    const cleanForcedType = typeof forcedType === "string" ? forcedType.trim().toLowerCase() : "";

    if (cleanForcedType === "iframe") {
      return {
        type: "iframe",
        platform: "IFRAME",
        embedUrl: url,
        url,
      };
    }

    if (cleanForcedType === "hls") {
      return {
        type: "hls",
        platform: "HLS",
        embedUrl: url,
        url,
      };
    }

    if (cleanForcedType === "video" || cleanForcedType === "direct") {
      return {
        type: cleanForcedType === "video" ? "video" : "direct",
        platform: "DIRECT",
        embedUrl: url,
        url,
      };
    }

    if (parsedUrl.pathname === "/api/media/proxy") {
      const innerTarget = parsedUrl.searchParams.get("url") || "";
      try {
        const innerParsed = new URL(innerTarget);
        if (/\.m3u8(?:$|\/)/i.test(innerParsed.pathname)) {
          return { type: "hls", platform: "HLS", embedUrl: url, url };
        }
      } catch (_) {}
      return { type: "video", platform: "DIRECT", embedUrl: url, url };
    }

    const ytMatch = url.match(
      /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtube-nocookie\.com\/embed\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/
    );
    if (ytMatch) {
      return {
        type: "youtube",
        platform: "YOUTUBE",
        id: ytMatch[1],
        embedUrl: `https://www.youtube.com/embed/${ytMatch[1]}?enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}&autoplay=1&rel=0`,
        url,
      };
    }

    const vimeoMatch = url.match(/vimeo\.com\/(?:.*\/)?(\d+)/);
    if (vimeoMatch) {
      return {
        type: "vimeo",
        platform: "VIMEO",
        id: vimeoMatch[1],
        embedUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}?autoplay=1`,
        url,
      };
    }

    const dmMatch = url.match(/(?:dailymotion\.com\/video\/|dai\.ly\/)([a-zA-Z0-9]+)/);
    if (dmMatch) {
      return {
        type: "dailymotion",
        platform: "DAILYMOTION",
        embedUrl: `https://www.dailymotion.com/embed/video/${dmMatch[1]}?autoplay=1`,
        url,
      };
    }

    const twitchVod = url.match(/twitch\.tv\/videos\/(\d+)/);
    if (twitchVod) {
      return {
        type: "twitch",
        platform: "TWITCH",
        embedUrl: `https://player.twitch.tv/?video=${twitchVod[1]}&parent=${window.location.hostname}`,
        url,
      };
    }

    const twitchMatch = url.match(/twitch\.tv\/([a-zA-Z0-9_]+)/);
    if (twitchMatch) {
      return {
        type: "twitch",
        platform: "TWITCH",
        embedUrl: `https://player.twitch.tv/?channel=${twitchMatch[1]}&parent=${window.location.hostname}`,
        url,
      };
    }

    const driveMatch = url.match(/(?:drive\.google\.com\/file\/d\/|drive\.google\.com\/open\?id=)([a-zA-Z0-9_-]+)/);
    if (driveMatch) {
      return {
        type: "drive",
        platform: "DRIVE",
        embedUrl: `https://drive.google.com/file/d/${driveMatch[1]}/preview`,
        url,
      };
    }

    if (
      (parsedUrl.hostname === "soundcloud.com" || parsedUrl.hostname.endsWith(".soundcloud.com")) &&
      parsedUrl.pathname.length > 1
    ) {
      return {
        type: "soundcloud",
        platform: "SOUNDCLOUD",
        embedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}&auto_play=true`,
        url,
      };
    }

    if (parsedUrl.hostname === "mixcloud.com" || parsedUrl.hostname.endsWith(".mixcloud.com")) {
      const mcSegments = parsedUrl.pathname.split("/").filter(Boolean);
      const mcReserved = new Set(["discover", "categories", "upload", "search", "pro", "live", "select"]);
      if (mcSegments.length >= 2 && !mcReserved.has(mcSegments[0].toLowerCase())) {
        const feedPath = `/${mcSegments.join("/")}/`;
        return {
          type: "mixcloud",
          platform: "MIXCLOUD",
          embedUrl: `https://player-widget.mixcloud.com/widget/iframe/?hide_cover=1&autoplay=1&feed=${encodeURIComponent(feedPath)}`,
          url,
        };
      }
    }

    if (
      (parsedUrl.hostname === "api.audius.co" && /^\/v1\/tracks\/[^/]+\/stream\/?$/i.test(parsedUrl.pathname)) ||
      (/(?:^|\.)audius\.co$/i.test(parsedUrl.hostname) && /^\/tracks\/(?:cidstream\/)?[^/]+/i.test(parsedUrl.pathname))
    ) {
      return {
        type: "direct",
        platform: "AUDIUS",
        embedUrl: url,
        url,
      };
    }

    if (/\.m3u8$/i.test(parsedUrl.pathname)) {
      return { type: "hls", platform: "HLS", embedUrl: url, url };
    }

    if (/\.(mp4|webm|ogg|mp3|wav)$/i.test(parsedUrl.pathname)) {
      return { type: "direct", platform: "DIRECT", embedUrl: url, url };
    }

    return { type: "iframe", platform: "IFRAME", embedUrl: url, url };
  }

  const externalScriptPromises = new Map();

  function loadExternalScript(src, isReady) {
    if (typeof isReady === "function" && isReady()) {
      return Promise.resolve(true);
    }
    if (externalScriptPromises.has(src)) {
      return externalScriptPromises.get(src);
    }
    const promise = new Promise((resolve) => {
      const existing = Array.from(document.getElementsByTagName("script")).find(
        (s) => s.src === src
      );
      if (existing) {
        if (existing.dataset.loaded === "true" || (typeof isReady === "function" && isReady())) {
          resolve(true);
          return;
        }
        existing.addEventListener("load", () => resolve(true), { once: true });
        existing.addEventListener(
          "error",
          () => {
            externalScriptPromises.delete(src);
            resolve(false);
          },
          { once: true }
        );
        return;
      }
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => {
        script.dataset.loaded = "true";
        resolve(true);
      };
      script.onerror = () => {
        script.remove();
        externalScriptPromises.delete(src);
        resolve(false);
      };
      document.head.appendChild(script);
    });
    externalScriptPromises.set(src, promise);
    return promise;
  }

  function ensureYouTubeIframeApi(timeoutMs = 10000) {
    if (window.YT?.Player) return Promise.resolve(true);
    loadExternalScript("https://www.youtube.com/iframe_api", () => Boolean(window.YT?.Player));
    return waitForYouTubePlayer(timeoutMs);
  }

  function ensureVimeoPlayerApi() {
    return loadExternalScript(
      "https://player.vimeo.com/api/player.js",
      () => Boolean(window.Vimeo?.Player)
    );
  }

  function ensureSoundCloudApi() {
    return loadExternalScript(
      "https://w.soundcloud.com/player/api.js",
      () => Boolean(window.SC?.Widget)
    );
  }

  function ensureHlsJs() {
    return loadExternalScript(
      "https://cdn.jsdelivr.net/npm/hls.js@latest",
      () => Boolean(window.Hls)
    );
  }

  function waitForYouTubePlayer(timeoutMs = 10000) {
    if (window.YT?.Player) return Promise.resolve(true);
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs;
      const prevReady = window.onYouTubeIframeAPIReady;
      let done = false;

      const finish = (ok) => {
        if (done) return;
        done = true;
        clearInterval(poll);
        resolve(ok);
      };

      if (typeof window.YT?.ready === "function") {
        try {
          window.YT.ready(() => finish(Boolean(window.YT?.Player)));
        } catch (_) {}
      }

      window.onYouTubeIframeAPIReady = () => {
        if (typeof prevReady === "function") {
          try { prevReady(); } catch (_) {}
        }
        finish(Boolean(window.YT?.Player));
      };

      const poll = setInterval(() => {
        if (window.YT?.Player) finish(true);
        else if (Date.now() >= deadline) finish(false);
      }, 100);
    });
  }

  function makePlaybackSnapshot(raw = {}) {
    const isPlaying = typeof raw?.isPlaying === "boolean" ? raw.isPlaying : undefined;
    let currentTime =
      typeof raw?.currentTime === "number" && Number.isFinite(raw.currentTime) && raw.currentTime >= 0
        ? raw.currentTime
        : undefined;
    if (isPlaying === true && typeof currentTime === "number") {
      if (typeof raw?.serverTime === "number" && typeof raw?.updatedAt === "number") {
        currentTime += Math.max(0, (raw.serverTime - raw.updatedAt) / 1000);
      } else if (typeof raw?.updatedAt === "number" && !("serverTime" in raw)) {
        currentTime += Math.max(0, (Date.now() - raw.updatedAt) / 1000);
      }
    }
    return {
      isPlaying,
      currentTime,
      receivedAtPerf: performance.now(),
    };
  }

  function getLiveSnapshotTime(snap) {
    if (!snap || typeof snap.currentTime !== "number" || !Number.isFinite(snap.currentTime)) {
      return undefined;
    }
    if (snap.isPlaying === true && typeof snap.receivedAtPerf === "number") {
      return snap.currentTime + Math.max(0, (performance.now() - snap.receivedAtPerf) / 1000);
    }
    return snap.currentTime;
  }

  function updatePendingSyncState(action, currentTime) {
    const prevTime = getLiveSnapshotTime(pendingSyncState);
    const nextPlaying =
      action === "play"
        ? true
        : action === "pause"
        ? false
        : pendingSyncState?.isPlaying;
    const nextTime =
      typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime >= 0
        ? currentTime
        : prevTime;
    pendingSyncState = {
      isPlaying: nextPlaying,
      currentTime: nextTime,
      receivedAtPerf: performance.now(),
    };
  }

  function isActivePlayerReady() {
    if (!activePlayer) return false;
    if (activePlatform === "YOUTUBE") return ytPlayerReady;
    if (activePlatform === "VIMEO") return vimeoPlayerReady;
    if (activePlatform === "SOUNDCLOUD") return scPlayerReady;
    if (activePlayer instanceof HTMLVideoElement) return htmlVideoReady || activePlayer.readyState >= 1;
    return true;
  }

  function bindAutoplayUnmuteOnInteraction() {
    if (autoplayUnmuteBound) return;
    autoplayUnmuteBound = true;
    const unmute = () => {
      autoplayUnmuteBound = false;
      if (!wasMutedForAutoplay || !activePlayer) return;
      wasMutedForAutoplay = false;
      try {
        if (activePlatform === "YOUTUBE" && ytPlayerReady && activePlayer.isMuted?.()) {
          activePlayer.unMute?.();
        } else if (activePlatform === "VIMEO" && vimeoPlayerReady) {
          activePlayer.getMuted?.().then((m) => {
            if (m) activePlayer.setMuted?.(false).catch(() => {});
          }).catch(() => {});
        } else if (activePlayer instanceof HTMLVideoElement && activePlayer.muted) {
          activePlayer.muted = false;
        }
      } catch (_) {}
    };
    document.addEventListener("pointerdown", unmute, { once: true });
    document.addEventListener("keydown", unmute, { once: true });
  }

  function scheduleYouTubeAutoplayFallback(seq) {
    clearTimeout(autoplayFallbackTimer);
    autoplayFallbackTimer = setTimeout(() => {
      if (
        seq !== mediaLoadSeq ||
        !wantRemotePlaying ||
        activePlatform !== "YOUTUBE" ||
        !ytPlayerReady ||
        !activePlayer ||
        typeof activePlayer.getPlayerState !== "function"
      ) {
        return;
      }
      const st = activePlayer.getPlayerState();
      if (
        st !== YT.PlayerState.PLAYING &&
        st !== YT.PlayerState.BUFFERING &&
        !activePlayer.isMuted?.()
      ) {
        wasMutedForAutoplay = true;
        suppressRemoteSync(1200);
        recordRemoteExpectation("play");
        activePlayer.mute?.();
        activePlayer.playVideo?.();
        showGlobalToast("Autoplay muted by browser — click anywhere to unmute", 4000);
        bindAutoplayUnmuteOnInteraction();
      }
    }, 1200);
  }

  async function safePlayHtmlVideo(video, seq) {
    if (!video) return;
    try {
      await video.play();
    } catch (err) {
      if (seq !== mediaLoadSeq || activePlayer !== video) return;
      if (err?.name === "NotAllowedError" && !video.muted) {
        wasMutedForAutoplay = true;
        video.muted = true;
        try {
          await video.play();
          showGlobalToast("Autoplay muted by browser — click anywhere to unmute", 4000);
          bindAutoplayUnmuteOnInteraction();
        } catch (_) {}
      }
    }
  }

  async function safePlayVimeo(vimeo, seq) {
    if (!vimeo) return;
    try {
      await vimeo.play();
    } catch (err) {
      if (seq !== mediaLoadSeq || activePlayer !== vimeo) return;
      if (err?.name === "NotAllowedError") {
        try {
          const alreadyMuted = await vimeo.getMuted().catch(() => false);
          if (!alreadyMuted) {
            wasMutedForAutoplay = true;
            await vimeo.setMuted(true);
            await vimeo.play();
            showGlobalToast("Autoplay muted by browser — click anywhere to unmute", 4000);
            bindAutoplayUnmuteOnInteraction();
          }
        } catch (_) {}
      }
    }
  }

  function formatSeconds(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "00:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function setTimelineVisual(cur, dur) {
    if (!timelineSlider) return;
    const safeDur = Number.isFinite(dur) && dur > 0 ? dur : 0;
    const safeCur = safeDur > 0 && Number.isFinite(cur) ? Math.min(safeDur, Math.max(0, cur)) : 0;
    const pct = safeDur > 0 ? (safeCur / safeDur) * 100 : 0;
    timelineSlider.max = String(safeDur);
    timelineSlider.value = String(safeCur);
    timelineSlider.style.setProperty("--timeline-progress", `${pct.toFixed(3)}%`);
  }

  function updateTimelineUI(cur, dur) {
    const safeDur = Number.isFinite(dur) && dur > 0 ? dur : 0;
    const safeCur = Number.isFinite(cur) && cur >= 0 ? cur : 0;
    if (safeDur > 0) lastKnownDuration = safeDur;
    if (timeDisplay) timeDisplay.textContent = `${formatSeconds(safeCur)} / ${formatSeconds(safeDur)}`;
    if (timelineSlider && !isDraggingTimeline) {
      setTimelineVisual(safeCur, safeDur);
    }
  }

  function emitSync(action, currentTime) {
    if (consumeRemoteExpectation(action, currentTime)) return;
    if (isRemoteSync || !activeRoomCode) return;
    if (!canControlPlayback()) return;
    const safeTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : undefined;
    socket.emit("sync-video", { roomCode: activeRoomCode, action, currentTime: safeTime });
  }

  function revokeActiveObjectUrl() {
    if (activeObjectUrl) {
      try {
        URL.revokeObjectURL(activeObjectUrl);
      } catch (_) {}
      activeObjectUrl = null;
    }
  }

  function renderEmptyVideoPlaceholder() {
    if (!videoStage) return;
    videoStage.innerHTML =
      '<section class="video-placeholder-wrap"><p class="video-placeholder">Paste any video or stream link above &amp; press Enter</p><button type="button" id="placeholder-local-file-btn" class="local-file-pill-btn">open local file</button></section>';
  }

  function hideLocalFileBanner() {
    if (!localFileBanner) return;
    localFileBanner.hidden = true;
    localFileBanner.textContent = "";
    localFileBanner.removeAttribute("title");
  }

  function showLocalFileBanner(fileName, userName) {
    if (!localFileBanner || !fileName) return;
    const sender = String(userName || "Partner").trim() || "Partner";
    localFileBanner.textContent = `${sender} loaded local file: ${fileName} — click to pick your copy`;
    localFileBanner.title = localFileBanner.textContent;
    localFileBanner.hidden = false;
  }

  function openLocalFilePicker(fromBanner = false) {
    pickingForPartnerPrompt = Boolean(fromBanner);
    localVideoInput?.click();
  }

  let pendingResolveUrl = "";

  function teardownCurrentPlayer() {
    closeRoomAppStage();
    clearInterval(playerPollTimer);
    clearRemoteSyncLocks();
    pendingResolveUrl = "";
    ytPlayerReady = false;
    vimeoPlayerReady = false;
    scPlayerReady = false;
    htmlVideoReady = false;
    wasMutedForAutoplay = false;
    lastKnownDuration = 0;
    lastPolledYouTubeTime = null;
    lastKnownScPosSec = null;
    currentLocalFileName = "";
    setIframeSyncHintVisible(false);
    if (activePlatform === "YOUTUBE" && activePlayer?.destroy) {
      try { activePlayer.destroy(); } catch (_) {}
    }
    if (activePlayer?._hls) {
      try { activePlayer._hls.destroy(); } catch (_) {}
    }
    if (activePlayer instanceof HTMLVideoElement) {
      try {
        activePlayer.pause();
        activePlayer.removeAttribute("src");
        activePlayer.load();
      } catch (_) {}
    }
    if (activePlayer instanceof HTMLIFrameElement) {
      try {
        activePlayer.src = "about:blank";
      } catch (_) {}
    }
    revokeActiveObjectUrl();
    activePlayer = null;
    activePlatform = null;
    activeMediaType = null;
  }

  const PLAY_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><polygon points="8.5,5.5 19,12 8.5,18.5" /></svg>';
  const PAUSE_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><rect x="7" y="5.5" width="3.5" height="13" rx="1" /><rect x="13.5" y="5.5" width="3.5" height="13" rx="1" /></svg>';

  function setPlayPauseIcon(isPlaying) {
    if (!playPauseBtn) return;
    playPauseBtn.innerHTML = isPlaying ? PAUSE_ICON_SVG : PLAY_ICON_SVG;
    playPauseBtn.setAttribute("aria-label", isPlaying ? "Pause" : "Play");
  }

  function setSyncBadgeState(status) {
    if (!platformBadge) return;
    const label = status || "SYNC";
    platformBadge.title = label === "SYNC" ? "Sync" : `Sync: ${label}`;
    platformBadge.setAttribute("aria-label", platformBadge.title);
    platformBadge.dataset.status = label;
    platformBadge.classList.toggle("is-syncing", label === "LOADING...");
    platformBadge.classList.toggle("active", label !== "SYNC" && label !== "LOADING...");
  }

  function destroyActivePlayer() {
    activeStreamCandidates = [];
    activeStreamCandidateIdx = 0;
    activeFallbackEmbedUrl = "";
    triedIframeFallbackForLoad = false;
    teardownCurrentPlayer();
    extBridgeHookReady = false;
    lastKnownExtTime = NaN;
    currentMediaUrl = "";
    window.postMessage({ source: "JAMMING_RESET_SYNC_TAB" }, window.location.origin);
    renderEmptyVideoPlaceholder();
    setSyncBadgeState("SYNC");
    setPlayPauseIcon(false);
    if (timeDisplay) timeDisplay.textContent = "00:00 / 00:00";
    setTimelineVisual(0, 0);
  }

  function attachHtmlVideoSyncListeners(
    video,
    seq,
    { initialState = null, broadcast = true, shouldAutoPlay = false, requestSyncOnReady = false } = {}
  ) {
    video.addEventListener(
      "loadedmetadata",
      () => {
        if (seq !== mediaLoadSeq || activePlayer !== video) return;
        htmlVideoReady = true;
        updateTimelineUI(video.currentTime, video.duration);
        const stateToApply = pendingSyncState || initialState;
        pendingSyncState = null;
        if (stateToApply) {
          const liveTime = getLiveSnapshotTime(stateToApply);
          suppressRemoteSync(1800);
          if (typeof liveTime === "number" && liveTime > 0) {
            recordRemoteExpectation("seek", liveTime);
            video.currentTime = liveTime;
          }
          if (stateToApply.isPlaying === false) {
            wantRemotePlaying = false;
            recordRemoteExpectation("pause", liveTime);
            video.pause();
            setPlayPauseIcon(false);
          } else if (stateToApply.isPlaying === true) {
            wantRemotePlaying = true;
            recordRemoteExpectation("play", liveTime);
            setPlayPauseIcon(true);
            safePlayHtmlVideo(video, seq);
          }
        } else if (!broadcast) {
          suppressRemoteSync(2500);
          recordRemoteExpectation("play", 0);
          wantRemotePlaying = true;
          safePlayHtmlVideo(video, seq);
        } else if (shouldAutoPlay) {
          safePlayHtmlVideo(video, seq);
        }
        if (requestSyncOnReady && activeRoomCode) {
          socket.emit("request-video-sync", { roomCode: activeRoomCode });
        }
      },
      { once: true }
    );
    video.addEventListener("play", () => {
      if (seq !== mediaLoadSeq || activePlayer !== video) return;
      setPlayPauseIcon(true);
      emitSync("play", video.currentTime);
    });
    video.addEventListener("pause", () => {
      if (seq !== mediaLoadSeq || activePlayer !== video) return;
      setPlayPauseIcon(false);
      emitSync("pause", video.currentTime);
    });
    video.addEventListener("seeked", () => {
      if (seq !== mediaLoadSeq || activePlayer !== video) return;
      emitSync("seek", video.currentTime);
    });
    video.addEventListener("durationchange", () => {
      if (seq !== mediaLoadSeq || activePlayer !== video) return;
      updateTimelineUI(video.currentTime, video.duration);
    });
    video.addEventListener("timeupdate", () => {
      if (seq !== mediaLoadSeq || activePlayer !== video) return;
      updateTimelineUI(video.currentTime, video.duration);
    });
    video.addEventListener("ended", () => {
      if (seq !== mediaLoadSeq || activePlayer !== video) return;
      setPlayPauseIcon(false);
      maybeAutoAdvanceQueue();
    });
  }

  function loadLocalVideoFile(file) {
    if (!file || !videoStage) return;

    const syncingToPartner =
      pickingForPartnerPrompt ||
      Boolean(partnerLocalFile && partnerLocalFile.fileName === file.name);
    pickingForPartnerPrompt = false;

    const preservedSyncState = syncingToPartner && pendingSyncState ? { ...pendingSyncState } : null;
    const seq = ++mediaLoadSeq;
    currentMediaUrl = "";
    pendingSyncState = preservedSyncState;
    partnerLocalFile = null;
    hideLocalFileBanner();
    teardownCurrentPlayer();

    if (searchInput) searchInput.value = "";
    currentLocalFileName = file.name || "local-video";
    activePlatform = "LOCAL";
    activeMediaType = "local";
    extensionExternalTabOpen = false;
    updateSyncedTabBadge();
    videoStage.innerHTML = "";
    setSyncBadgeState("LOCAL");
    setPlayPauseIcon(false);
    if (timeDisplay) timeDisplay.textContent = "00:00 / 00:00";
    setTimelineVisual(0, 0);

    const objectUrl = URL.createObjectURL(file);
    activeObjectUrl = objectUrl;

    const video = document.createElement("video");
    video.className = "active-player";
    video.controls = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.style.width = "100%";
    video.style.height = "100%";
    video.addEventListener("error", () => {
      if (seq !== mediaLoadSeq || activePlayer !== video) return;
      showGlobalToast("This video codec/container cannot be played by your browser.");
    });
    videoStage.appendChild(video);
    activePlayer = video;
    video.src = objectUrl;

    attachHtmlVideoSyncListeners(video, seq, {
      initialState: preservedSyncState,
      broadcast: true,
      shouldAutoPlay: false,
      requestSyncOnReady: syncingToPartner,
    });

    if (activeRoomCode && canControlPlayback() && !syncingToPartner) {
      socket.emit("local-video-selected", {
        roomId: activeRoomCode,
        roomCode: activeRoomCode,
        fileName: file.name,
        userName: currentUser?.fullName || currentUser?.username || "Partner",
      });
    }
  }

  async function applyRemoteSync({ action, currentTime, seekThreshold }) {
    if (!activePlayer || !isActivePlayerReady()) {
      if (action === "play" || action === "pause" || action === "seek") {
        updatePendingSyncState(action, currentTime);
      }
      return;
    }

    const seq = mediaLoadSeq;
    const defaultThreshold = action === "play" ? 1 : action === "seek" ? 0.5 : 0.35;
    const threshold = typeof seekThreshold === "number" ? seekThreshold : defaultThreshold;
    suppressRemoteSync(1500);

    try {
      if (activePlatform === "YOUTUBE") {
        const cur = typeof activePlayer.getCurrentTime === "function" ? activePlayer.getCurrentTime() : null;
        const playerState =
          typeof activePlayer.getPlayerState === "function" ? activePlayer.getPlayerState() : null;
        const needSeek =
          typeof currentTime === "number" && (cur === null || Math.abs(cur - currentTime) > threshold);

        if (action === "play") {
          wantRemotePlaying = true;
          shouldStayPausedUntil = 0;
          if (needSeek) {
            recordRemoteExpectation("seek", currentTime);
            lastPolledYouTubeTime = currentTime;
            activePlayer.seekTo(currentTime, true);
          }
          if (needSeek || playerState !== YT.PlayerState.PLAYING) {
            recordRemoteExpectation("play", currentTime);
          }
          if (typeof activePlayer.playVideo === "function") activePlayer.playVideo();
          setPlayPauseIcon(true);
          scheduleYouTubeAutoplayFallback(seq);
        } else if (action === "pause") {
          wantRemotePlaying = false;
          clearTimeout(autoplayFallbackTimer);
          shouldStayPausedUntil = performance.now() + 2000;
          if (needSeek) {
            recordRemoteExpectation("seek", currentTime);
            lastPolledYouTubeTime = currentTime;
            activePlayer.seekTo(currentTime, true);
          }
          if (needSeek || playerState !== YT.PlayerState.PAUSED) {
            recordRemoteExpectation("pause", currentTime);
          }
          if (typeof activePlayer.pauseVideo === "function") activePlayer.pauseVideo();
          setPlayPauseIcon(false);
        } else if (action === "seek" && needSeek) {
          const wasPlaying = playerState === YT.PlayerState.PLAYING;
          if (!wasPlaying) {
            shouldStayPausedUntil = performance.now() + 2000;
          }
          recordRemoteExpectation("seek", currentTime);
          if (wasPlaying) recordRemoteExpectation("play", currentTime);
          lastPolledYouTubeTime = currentTime;
          activePlayer.seekTo(currentTime, true);
          if (!wasPlaying && typeof activePlayer.pauseVideo === "function") {
            activePlayer.pauseVideo();
          }
        }
      } else if (activePlatform === "VIMEO") {
        const cur = typeof currentTime === "number" ? await activePlayer.getCurrentTime().catch(() => null) : null;
        const needSeek =
          typeof currentTime === "number" && (cur === null || Math.abs(cur - currentTime) > threshold);
        if (needSeek) {
          recordRemoteExpectation("seek", currentTime);
          await activePlayer.setCurrentTime(currentTime).catch(() => {});
        }
        if (action === "play") {
          wantRemotePlaying = true;
          const paused = await activePlayer.getPaused().catch(() => true);
          if (needSeek || paused) recordRemoteExpectation("play", currentTime);
          await safePlayVimeo(activePlayer, seq);
          setPlayPauseIcon(true);
        } else if (action === "pause") {
          wantRemotePlaying = false;
          const paused = await activePlayer.getPaused().catch(() => false);
          if (needSeek || !paused) recordRemoteExpectation("pause", currentTime);
          await activePlayer.pause().catch(() => {});
          setPlayPauseIcon(false);
        }
      } else if (activePlatform === "SOUNDCLOUD") {
        const needSeek =
          typeof currentTime === "number" &&
          (lastKnownScPosSec === null || Math.abs(lastKnownScPosSec - currentTime) > threshold);
        if (needSeek) {
          recordRemoteExpectation("seek", currentTime);
          lastKnownScPosSec = currentTime;
          activePlayer.seekTo(currentTime * 1000);
        }
        if (action === "play") {
          wantRemotePlaying = true;
          recordRemoteExpectation("play", currentTime);
          activePlayer.play();
          setPlayPauseIcon(true);
        } else if (action === "pause") {
          wantRemotePlaying = false;
          recordRemoteExpectation("pause", currentTime);
          activePlayer.pause();
          setPlayPauseIcon(false);
        }
      } else if (activePlayer instanceof HTMLVideoElement) {
        const needSeek =
          typeof currentTime === "number" && Math.abs(activePlayer.currentTime - currentTime) > threshold;
        if (needSeek) {
          recordRemoteExpectation("seek", currentTime);
          activePlayer.currentTime = currentTime;
        }
        if (action === "play") {
          wantRemotePlaying = true;
          if (needSeek || activePlayer.paused) recordRemoteExpectation("play", currentTime);
          setPlayPauseIcon(true);
          await safePlayHtmlVideo(activePlayer, seq);
        } else if (action === "pause") {
          wantRemotePlaying = false;
          if (needSeek || !activePlayer.paused) recordRemoteExpectation("pause", currentTime);
          activePlayer.pause();
          setPlayPauseIcon(false);
        }
      }
    } catch (_) {}
  }

  async function syncPlayerToSnapshot(snap, { forceSeek = false } = {}) {
    if (!snap) return;
    const liveTime = getLiveSnapshotTime(snap);
    const targetAction =
      snap.isPlaying === true ? "play" : snap.isPlaying === false ? "pause" : "seek";
    const seekThreshold = forceSeek ? 0.35 : targetAction === "play" ? 1.5 : 0.35;
    await applyRemoteSync({ action: targetAction, currentTime: liveTime, seekThreshold });
  }

  function stopDriftSyncLoop() {
    if (driftSyncTimer) {
      clearInterval(driftSyncTimer);
      driftSyncTimer = null;
    }
  }

  async function runDriftSyncTick() {
    if (!activeRoomCode || !activePlayer || !isActivePlayerReady()) return;
    if (isDraggingTimeline || isRemoteSync || document.visibilityState !== "visible") return;
    const isOwner = Boolean(currentRoomState?.ownerId && currentUser?.userId && currentRoomState.ownerId === currentUser.userId);
    let isCurrentlyPlaying = false;
    let curTime = NaN;
    try {
      if (activePlatform === "YOUTUBE" && typeof activePlayer.getPlayerState === "function") {
        isCurrentlyPlaying = activePlayer.getPlayerState() === YT.PlayerState.PLAYING;
        curTime = activePlayer.getCurrentTime?.();
      } else if (activePlatform === "VIMEO") {
        isCurrentlyPlaying = !(await activePlayer.getPaused().catch(() => true));
        curTime = await activePlayer.getCurrentTime().catch(() => NaN);
      } else if (activePlatform === "SOUNDCLOUD") {
        isCurrentlyPlaying = playPauseBtn?.getAttribute("aria-label") === "Pause";
        curTime = typeof lastKnownScPosSec === "number" ? lastKnownScPosSec : NaN;
      } else if (activePlayer instanceof HTMLVideoElement) {
        isCurrentlyPlaying = !activePlayer.paused && !activePlayer.ended && !activePlayer.seeking;
        curTime = activePlayer.currentTime;
      } else {
        return;
      }
    } catch (_) {
      return;
    }
    if (!isCurrentlyPlaying) return;
    if (isOwner && Number.isFinite(curTime) && curTime >= 0) {
      socket.emit("sync-video", {
        roomCode: activeRoomCode,
        action: "heartbeat",
        currentTime: curTime,
      });
    } else if (!isOwner) {
      socket.emit("request-video-sync", {
        roomCode: activeRoomCode,
        driftCheck: true,
      });
    }
  }

  function startDriftSyncLoop() {
    stopDriftSyncLoop();
    driftSyncTimer = setInterval(runDriftSyncTick, 5000);
  }

  async function resolveExternalMediaBeforeEmbed(targetUrl) {
    return withAppLoader("RESOLVING VIDEO STREAM...", async () => {
      try {
        const headers = {};
        if (currentUser?.userId) {
          headers["x-user-id"] = currentUser.userId;
        }
        const res = await fetch(`/api/media/resolve?url=${encodeURIComponent(targetUrl)}`, {
          credentials: "same-origin",
          headers,
        });
        if (!res.ok) {
          return { type: "iframe", embedUrl: targetUrl, fallbackEmbedUrl: targetUrl, candidates: [] };
        }
        const data = await res.json().catch(() => null);
        const candidates = Array.isArray(data?.candidates)
          ? data.candidates
              .filter(
                (c) =>
                  c &&
                  (c.type === "hls" || c.type === "video") &&
                  typeof c.streamUrl === "string" &&
                  c.streamUrl.trim()
              )
              .map((c) => ({
                type: c.type,
                streamUrl: c.streamUrl.trim(),
                referer: typeof c.referer === "string" ? c.referer.trim() : "",
              }))
          : [];
        const fallbackEmbedUrl =
          typeof data?.fallbackEmbedUrl === "string" && data.fallbackEmbedUrl.trim()
            ? data.fallbackEmbedUrl.trim()
            : typeof data?.embedUrl === "string" && data.embedUrl.trim()
            ? data.embedUrl.trim()
            : targetUrl;

        if (
          data &&
          (data.type === "hls" || data.type === "video") &&
          typeof data.streamUrl === "string" &&
          data.streamUrl.trim()
        ) {
          const primary = {
            type: data.type,
            streamUrl: data.streamUrl.trim(),
            referer: typeof data.referer === "string" ? data.referer.trim() : "",
          };
          return {
            ...primary,
            candidates: candidates.length > 0 ? candidates : [primary],
            fallbackEmbedUrl,
          };
        }
        if (data && data.type === "iframe" && fallbackEmbedUrl) {
          return { type: "iframe", embedUrl: fallbackEmbedUrl, fallbackEmbedUrl, candidates: [] };
        }
      } catch (_) {}
      return { type: "iframe", embedUrl: targetUrl, fallbackEmbedUrl: targetUrl, candidates: [] };
    });
  }

  function tryNextStreamCandidateOrFallback(seq, broadcast, initialState, errorToastMsg) {
    if (seq !== mediaLoadSeq) return false;
    const canCascadeBroadcast = Boolean(broadcast && (!activeRoomCode || canControlPlayback()));
    if (!canCascadeBroadcast) {
      if (errorToastMsg) showGlobalToast(errorToastMsg, 4500);
      return false;
    }

    const nextIdx = activeStreamCandidateIdx + 1;
    if (nextIdx < activeStreamCandidates.length) {
      activeStreamCandidateIdx = nextIdx;
      const nextCand = activeStreamCandidates[nextIdx];
      const nextProxiedUrl = buildProxiedMediaUrl(nextCand.streamUrl, nextCand.referer || "");
      loadMediaEmbed(
        nextProxiedUrl,
        true,
        {
          isPlaying: initialState?.isPlaying !== false,
          currentTime: 0,
          __isCascadeFallback: true,
        },
        nextCand.type
      );
      return true;
    }

    if (!triedIframeFallbackForLoad && activeFallbackEmbedUrl) {
      triedIframeFallbackForLoad = true;
      showGlobalToast("Direct stream failed — switching to embedded player.", 3200);
      loadMediaEmbed(
        activeFallbackEmbedUrl,
        true,
        {
          isPlaying: initialState?.isPlaying !== false,
          currentTime: 0,
          __isCascadeFallback: true,
        },
        "iframe"
      );
      return true;
    }

    if (errorToastMsg) showGlobalToast(errorToastMsg, 4500);
    return false;
  }

  async function loadMediaEmbed(rawUrl, broadcast = true, playbackState = null, forcedType = null) {
    let parsed = parseMediaUrl(rawUrl, forcedType);
    if (!parsed || !videoStage) {
      if (broadcast && String(rawUrl || "").trim()) {
        showGlobalToast("Please enter a valid http:// or https:// URL.");
      }
      return;
    }

    const cleanForced = typeof forcedType === "string" ? forcedType.trim() : "";
    const isCascadeFallback = Boolean(playbackState?.__isCascadeFallback);
    if (broadcast && !cleanForced && !isCascadeFallback) {
      const nowMs = Date.now();
      if (lastLoadMediaAttempt.url === parsed.url && nowMs - lastLoadMediaAttempt.at < 600) {
        return;
      }
      lastLoadMediaAttempt = { url: parsed.url, at: nowMs };
    }
    if (broadcast && !cleanForced && parsed.type === "iframe" && pendingResolveUrl === parsed.url) {
      return;
    }

    if (!isCascadeFallback) {
      activeStreamCandidates = [];
      activeStreamCandidateIdx = 0;
      activeFallbackEmbedUrl = "";
      triedIframeFallbackForLoad = false;
    }

    const cleanPlaybackState = playbackState
      ? {
          isPlaying: playbackState.isPlaying,
          currentTime: playbackState.currentTime,
          receivedAtPerf: playbackState.receivedAtPerf,
        }
      : null;

    const seq = ++mediaLoadSeq;
    pendingSyncState = cleanPlaybackState ? { ...cleanPlaybackState } : null;
    partnerLocalFile = null;
    pickingForPartnerPrompt = false;
    extensionExternalTabOpen = false;
    extBridgeHookReady = false;
    lastKnownExtTime = NaN;
    updateSyncedTabBadge();
    hideLocalFileBanner();
    teardownCurrentPlayer();
    window.postMessage({ source: "JAMMING_RESET_SYNC_TAB" }, window.location.origin);

    if (broadcast && !cleanForced && parsed.type === "iframe") {
      pendingResolveUrl = parsed.url;
      setSyncBadgeState("LOADING...");
      videoStage.innerHTML =
        '<section class="video-placeholder-wrap"><p class="video-placeholder">Resolving video stream...</p></section>';
      const resolved = await resolveExternalMediaBeforeEmbed(parsed.url);
      if (pendingResolveUrl === parsed.url) {
        pendingResolveUrl = "";
      }
      if (seq !== mediaLoadSeq) return;

      activeFallbackEmbedUrl = resolved.fallbackEmbedUrl || parsed.url;
      activeStreamCandidates = Array.isArray(resolved.candidates) ? resolved.candidates : [];
      activeStreamCandidateIdx = 0;

      if ((resolved.type === "hls" || resolved.type === "video") && resolved.streamUrl) {
        const proxiedUrl = buildProxiedMediaUrl(resolved.streamUrl, resolved.referer || "");
        const resolvedParsed = parseMediaUrl(proxiedUrl, resolved.type);
        if (resolvedParsed) {
          parsed = resolvedParsed;
        }
      } else if (resolved.type === "iframe" && resolved.embedUrl) {
        triedIframeFallbackForLoad = true;
        const fallbackParsed = parseMediaUrl(resolved.embedUrl, "iframe");
        if (fallbackParsed) {
          parsed = fallbackParsed;
        }
      }
    }

    if (parsed.url.startsWith("/api/media/proxy?")) {
      await ensureProxySessionReady();
      if (seq !== mediaLoadSeq) return;
    }

    currentMediaUrl = parsed.url;

    if (broadcast && activeRoomCode && parsed.url) {
      if (!canControlPlayback()) {
        notifyControlDenied();
        return;
      }
      socket.emit("sync-video", {
        roomCode: activeRoomCode,
        action: "load",
        url: parsed.url,
        streamUrl: parsed.url,
        type: parsed.type,
        mediaType: parsed.type,
      });
    }

    let ytApiAvailable = false;
    if (parsed.platform === "YOUTUBE") {
      ytApiAvailable = await ensureYouTubeIframeApi();
      if (seq !== mediaLoadSeq) return;
    } else if (parsed.platform === "VIMEO") {
      await ensureVimeoPlayerApi();
      if (seq !== mediaLoadSeq) return;
    } else if (parsed.platform === "SOUNDCLOUD") {
      await ensureSoundCloudApi();
      if (seq !== mediaLoadSeq) return;
    } else if (parsed.type === "hls" || parsed.platform === "HLS") {
      await ensureHlsJs();
      if (seq !== mediaLoadSeq) return;
    }

    activePlatform = parsed.platform;
    activeMediaType = parsed.type;
    if (parsed.type !== "iframe") {
      extensionExternalTabOpen = false;
      updateSyncedTabBadge();
    }
    videoStage.innerHTML = "";
    setSyncBadgeState(parsed.platform);

    const initialState = pendingSyncState || playbackState;
    const shouldAutoPlay = initialState?.isPlaying !== false;

    if (parsed.platform === "YOUTUBE" && ytApiAvailable && window.YT?.Player) {
      const mount = document.createElement("div");
      mount.id = "yt-player-mount";
      mount.style.width = "100%";
      mount.style.height = "100%";
      videoStage.appendChild(mount);

      activePlayer = new YT.Player("yt-player-mount", {
        width: "100%",
        height: "100%",
        videoId: parsed.id,
        playerVars: {
          autoplay: shouldAutoPlay ? 1 : 0,
          enablejsapi: 1,
          origin: window.location.origin,
          rel: 0,
          playsinline: 1,
        },
        events: {
          onReady: (e) => {
            if (seq !== mediaLoadSeq || activePlayer !== e.target) return;
            const ytIframe = typeof e.target.getIframe === "function" ? e.target.getIframe() : null;
            if (ytIframe) {
              ytIframe.removeAttribute("width");
              ytIframe.removeAttribute("height");
              ytIframe.style.position = "absolute";
              ytIframe.style.inset = "0";
              ytIframe.style.width = "100%";
              ytIframe.style.height = "100%";
            }
            ytPlayerReady = true;
            const stateToApply = pendingSyncState || initialState;
            pendingSyncState = null;

            if (stateToApply) {
              const liveTime = getLiveSnapshotTime(stateToApply);
              suppressRemoteSync(1800);
              if (stateToApply.isPlaying === false) {
                wantRemotePlaying = false;
                shouldStayPausedUntil = performance.now() + 2000;
                if (typeof liveTime === "number" && liveTime > 0) {
                  recordRemoteExpectation("seek", liveTime);
                  lastPolledYouTubeTime = liveTime;
                  e.target.seekTo(liveTime, true);
                }
                recordRemoteExpectation("pause", liveTime);
                e.target.pauseVideo();
                setPlayPauseIcon(false);
              } else if (stateToApply.isPlaying === true) {
                wantRemotePlaying = true;
                shouldStayPausedUntil = 0;
                if (typeof liveTime === "number" && liveTime > 0) {
                  recordRemoteExpectation("seek", liveTime);
                  lastPolledYouTubeTime = liveTime;
                  e.target.seekTo(liveTime, true);
                }
                recordRemoteExpectation("play", liveTime);
                e.target.playVideo();
                setPlayPauseIcon(true);
                scheduleYouTubeAutoplayFallback(seq);
              } else if (typeof liveTime === "number" && liveTime > 0) {
                recordRemoteExpectation("seek", liveTime);
                lastPolledYouTubeTime = liveTime;
                e.target.seekTo(liveTime, true);
              }
            } else if (!broadcast) {
              suppressRemoteSync(2500);
              recordRemoteExpectation("play", 0);
              wantRemotePlaying = true;
              scheduleYouTubeAutoplayFallback(seq);
            }

            playerPollTimer = setInterval(() => {
              if (
                seq !== mediaLoadSeq ||
                !activePlayer ||
                typeof activePlayer.getCurrentTime !== "function"
              ) {
                return;
              }
              const cur = activePlayer.getCurrentTime();
              const dur = activePlayer.getDuration();
              updateTimelineUI(cur, dur);
              if (
                !isRemoteSync &&
                activePlayer.getPlayerState?.() === YT.PlayerState.PAUSED &&
                typeof lastPolledYouTubeTime === "number" &&
                Math.abs(cur - lastPolledYouTubeTime) > 1.5
              ) {
                emitSync("seek", cur);
              }
              lastPolledYouTubeTime = cur;
            }, 500);
          },
          onStateChange: (e) => {
            if (seq !== mediaLoadSeq || activePlayer !== e.target) return;
            const t = typeof e.target.getCurrentTime === "function" ? e.target.getCurrentTime() : 0;
            lastPolledYouTubeTime = t;
            if (e.data === YT.PlayerState.PLAYING) {
              clearTimeout(autoplayFallbackTimer);
              if (performance.now() < shouldStayPausedUntil) {
                suppressRemoteSync(1000);
                recordRemoteExpectation("pause", t);
                e.target.pauseVideo?.();
                setPlayPauseIcon(false);
                return;
              }
              setPlayPauseIcon(true);
              emitSync("play", t);
            } else if (e.data === YT.PlayerState.PAUSED) {
              setPlayPauseIcon(false);
              emitSync("pause", t);
            } else if (e.data === YT.PlayerState.ENDED) {
              setPlayPauseIcon(false);
              maybeAutoAdvanceQueue();
            }
          },
        },
      });
    } else if (parsed.platform === "VIMEO" && window.Vimeo?.Player) {
      const iframe = document.createElement("iframe");
      iframe.src = `https://player.vimeo.com/video/${parsed.id}?autoplay=${shouldAutoPlay ? 1 : 0}`;
      iframe.allow = "autoplay; fullscreen; picture-in-picture";
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      iframe.style.border = "0";
      videoStage.appendChild(iframe);

      const vimeo = new Vimeo.Player(iframe);
      activePlayer = vimeo;
      vimeo.ready().then(async () => {
        if (seq !== mediaLoadSeq || activePlayer !== vimeo) return;
        vimeoPlayerReady = true;
        const stateToApply = pendingSyncState || initialState;
        pendingSyncState = null;

        if (stateToApply) {
          const liveTime = getLiveSnapshotTime(stateToApply);
          suppressRemoteSync(1800);
          if (typeof liveTime === "number" && liveTime > 0) {
            recordRemoteExpectation("seek", liveTime);
            await vimeo.setCurrentTime(liveTime).catch(() => {});
          }
          if (stateToApply.isPlaying === false) {
            wantRemotePlaying = false;
            recordRemoteExpectation("pause", liveTime);
            await vimeo.pause().catch(() => {});
            setPlayPauseIcon(false);
          } else if (stateToApply.isPlaying === true) {
            wantRemotePlaying = true;
            recordRemoteExpectation("play", liveTime);
            await safePlayVimeo(vimeo, seq);
            setPlayPauseIcon(true);
          }
        } else if (!broadcast) {
          suppressRemoteSync(2500);
          recordRemoteExpectation("play", 0);
          wantRemotePlaying = true;
        }
      }).catch(() => {});

      vimeo.on("play", async () => {
        if (seq !== mediaLoadSeq || activePlayer !== vimeo) return;
        setPlayPauseIcon(true);
        emitSync("play", await vimeo.getCurrentTime().catch(() => 0));
      });
      vimeo.on("pause", async () => {
        if (seq !== mediaLoadSeq || activePlayer !== vimeo) return;
        setPlayPauseIcon(false);
        emitSync("pause", await vimeo.getCurrentTime().catch(() => 0));
      });
      vimeo.on("seeked", (d) => {
        if (seq !== mediaLoadSeq || activePlayer !== vimeo) return;
        emitSync("seek", d.seconds);
      });
      vimeo.on("timeupdate", (d) => {
        if (seq !== mediaLoadSeq || activePlayer !== vimeo) return;
        updateTimelineUI(d.seconds, d.duration);
      });
      vimeo.on("ended", () => {
        if (seq !== mediaLoadSeq || activePlayer !== vimeo) return;
        setPlayPauseIcon(false);
        maybeAutoAdvanceQueue();
      });
    } else if (parsed.platform === "SOUNDCLOUD" && window.SC?.Widget) {
      const iframe = document.createElement("iframe");
      iframe.src = `https://w.soundcloud.com/player/?url=${encodeURIComponent(parsed.url)}&auto_play=${shouldAutoPlay ? "true" : "false"}`;
      iframe.allow = "autoplay";
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      iframe.style.border = "0";
      videoStage.appendChild(iframe);

      const sc = SC.Widget(iframe);
      activePlayer = sc;
      sc.bind(SC.Widget.Events.READY, () => {
        if (seq !== mediaLoadSeq || activePlayer !== sc) return;
        scPlayerReady = true;
        const stateToApply = pendingSyncState || initialState;
        pendingSyncState = null;
        sc.getDuration((dur) => {
          if (dur > 0) lastKnownDuration = dur / 1000;
        });
        if (stateToApply) {
          const liveTime = getLiveSnapshotTime(stateToApply);
          suppressRemoteSync(1800);
          if (typeof liveTime === "number" && liveTime > 0) {
            recordRemoteExpectation("seek", liveTime);
            lastKnownScPosSec = liveTime;
            sc.seekTo(liveTime * 1000);
          }
          if (stateToApply.isPlaying === false) {
            wantRemotePlaying = false;
            recordRemoteExpectation("pause", liveTime);
            sc.pause();
            setPlayPauseIcon(false);
          } else if (stateToApply.isPlaying === true) {
            wantRemotePlaying = true;
            recordRemoteExpectation("play", liveTime);
            sc.play();
            setPlayPauseIcon(true);
          }
        } else if (!broadcast) {
          suppressRemoteSync(2500);
          recordRemoteExpectation("play", 0);
          wantRemotePlaying = true;
        }
      });
      sc.bind(SC.Widget.Events.PLAY, () => {
        if (seq !== mediaLoadSeq || activePlayer !== sc) return;
        setPlayPauseIcon(true);
        sc.getPosition((ms) => {
          if (seq !== mediaLoadSeq || activePlayer !== sc) return;
          lastKnownScPosSec = ms / 1000;
          emitSync("play", lastKnownScPosSec);
        });
      });
      sc.bind(SC.Widget.Events.PAUSE, () => {
        if (seq !== mediaLoadSeq || activePlayer !== sc) return;
        setPlayPauseIcon(false);
        sc.getPosition((ms) => {
          if (seq !== mediaLoadSeq || activePlayer !== sc) return;
          lastKnownScPosSec = ms / 1000;
          emitSync("pause", lastKnownScPosSec);
        });
      });
      sc.bind(SC.Widget.Events.PLAY_PROGRESS, (d) => {
        if (seq !== mediaLoadSeq || activePlayer !== sc) return;
        lastKnownScPosSec = d.currentPosition / 1000;
        if (lastKnownDuration > 0) {
          updateTimelineUI(lastKnownScPosSec, lastKnownDuration);
        } else {
          sc.getDuration((dur) => updateTimelineUI(lastKnownScPosSec, dur / 1000));
        }
      });
      sc.bind(SC.Widget.Events.FINISH, () => {
        if (seq !== mediaLoadSeq || activePlayer !== sc) return;
        setPlayPauseIcon(false);
        maybeAutoAdvanceQueue();
      });
    } else if (parsed.type === "hls" || parsed.type === "direct" || parsed.type === "video" || parsed.platform === "HLS" || parsed.platform === "DIRECT") {
      setIframeSyncHintVisible(false);
      const video = document.createElement("video");
      video.className = "active-player";
      video.controls = true;
      video.autoplay = shouldAutoPlay;
      video.playsInline = true;
      video.setAttribute("playsinline", "");
      video.setAttribute("webkit-playsinline", "");
      video.style.width = "100%";
      video.style.height = "100%";
      videoStage.appendChild(video);
      activePlayer = video;

      if (parsed.type === "hls" || parsed.platform === "HLS") {
        const directFallbackUrl = unwrapProxyStreamUrl(parsed.embedUrl);
        if (window.Hls?.isSupported()) {
          const mountHlsSource = (sourceUrl, triedDirectFallback = false) => {
            if (seq !== mediaLoadSeq || activePlayer !== video) return;
            if (video._hls) {
              try { video._hls.destroy(); } catch (_) {}
              video._hls = null;
            }
            const hls = new Hls({
              xhrSetup(xhr, reqUrl) {
                const isProxyRequest =
                  typeof reqUrl === "string" &&
                  (reqUrl.startsWith("/api/media/proxy") ||
                    reqUrl.startsWith(`${window.location.origin}/api/media/proxy`));
                if (isProxyRequest) {
                  xhr.withCredentials = true;
                  if (currentUser?.userId) {
                    xhr.setRequestHeader("x-user-id", currentUser.userId);
                  }
                }
              },
            });
            let hlsNetworkRetries = 0;
            let hlsMediaRetries = 0;
            hls.on(window.Hls.Events.ERROR, (_event, data) => {
              if (!data?.fatal || seq !== mediaLoadSeq || activePlayer !== video) return;
              const httpCode = Number(data?.response?.code || data?.networkDetails?.status || 0);
              const isProxyHttpError = httpCode === 403 || httpCode === 415 || httpCode === 502;

              if (
                data.type === window.Hls.ErrorTypes.NETWORK_ERROR &&
                !triedDirectFallback &&
                directFallbackUrl &&
                (isProxyHttpError || hlsNetworkRetries >= 1)
              ) {
                mountHlsSource(directFallbackUrl, true);
                return;
              }
              if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && hlsNetworkRetries < 1) {
                hlsNetworkRetries += 1;
                hls.startLoad();
              } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && hlsMediaRetries < 1) {
                hlsMediaRetries += 1;
                hls.recoverMediaError();
              } else {
                hls.destroy();
                if (video._hls === hls) video._hls = null;
                const errMsg =
                  httpCode === 403 || httpCode === 401 || httpCode === 404 || httpCode === 410
                    ? "Stream token expired or blocked by CDN. Try reloading the embed link."
                    : triedDirectFallback && data.type === window.Hls.ErrorTypes.NETWORK_ERROR
                    ? "Stream token expired or blocked by CDN/CORS. Try reloading the embed link."
                    : "Could not load HLS stream.";
                tryNextStreamCandidateOrFallback(seq, broadcast, initialState, errMsg);
              }
            });
            hls.loadSource(sourceUrl);
            hls.attachMedia(video);
            video._hls = hls;
          };
          mountHlsSource(parsed.embedUrl, false);
        } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.addEventListener("error", () => {
            if (seq !== mediaLoadSeq || activePlayer !== video) return;
            if (directFallbackUrl && !video.dataset.directFallbackTried) {
              video.dataset.directFallbackTried = "1";
              video.src = directFallbackUrl;
              video.load();
            } else {
              tryNextStreamCandidateOrFallback(
                seq,
                broadcast,
                initialState,
                "Stream token expired or unable to play HLS stream."
              );
            }
          });
          video.src = parsed.embedUrl;
        } else {
          video.src = parsed.embedUrl;
        }
      } else {
        video.addEventListener("error", () => {
          if (seq !== mediaLoadSeq || activePlayer !== video) return;
          tryNextStreamCandidateOrFallback(
            seq,
            broadcast,
            initialState,
            "Could not play direct video stream."
          );
        });
        video.src = parsed.embedUrl;
      }

      attachHtmlVideoSyncListeners(video, seq, {
        initialState,
        broadcast,
        shouldAutoPlay,
      });
    } else {
      const isGenericIframe = parsed.type === "iframe";
      const safeSrc = sanitizeMediaHttpUrl(parsed.embedUrl) || sanitizeMediaHttpUrl(parsed.url);
      if (!safeSrc) {
        destroyActivePlayer();
        if (isGenericIframe) {
          showGlobalToast("Please enter a valid http:// or https:// URL.");
        }
        return;
      }
      const iframe = document.createElement("iframe");
      if (isGenericIframe) iframe.className = "active-player";
      iframe.src = safeSrc;
      iframe.allow = "autoplay; fullscreen; picture-in-picture; encrypted-media";
      iframe.allowFullscreen = true;
      iframe.setAttribute("allowfullscreen", "");
      if (isGenericIframe) {
        iframe.referrerPolicy = "strict-origin-when-cross-origin";
        iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      }
      iframe.style.position = "absolute";
      iframe.style.inset = "0";
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      iframe.style.border = "0";
      videoStage.appendChild(iframe);
      activePlayer = iframe;
      if (isGenericIframe) {
        pendingSyncState = pendingSyncState || (initialState ? { ...initialState } : null);
        setIframeSyncHintVisible(true);
        const openTabBtn = document.createElement("button");
        openTabBtn.type = "button";
        openTabBtn.id = "open-synced-tab-btn";
        openTabBtn.className = "open-synced-tab-pill";
        openTabBtn.textContent = "Open in external tab";
        openTabBtn.title = "Pop out and sync this video in a separate tab";
        openTabBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openUrlInSyncedTab(parsed.url || safeSrc);
        });
        videoStage.appendChild(openTabBtn);
      } else {
        pendingSyncState = null;
      }
    }
  }

  // --- SEARCH BAR, PLAY/PAUSE & TIMELINE CONTROLS ---
  searchBtn?.addEventListener("click", () => {
    if (activeRoomCode && !canControlPlayback()) {
      notifyControlDenied();
      return;
    }
    const val = searchInput?.value.trim();
    if (val) loadMediaEmbed(val, true);
  });

  searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (activeRoomCode && !canControlPlayback()) {
        notifyControlDenied();
        return;
      }
      const val = searchInput.value.trim();
      if (val) loadMediaEmbed(val, true);
    }
  });

  searchInput?.addEventListener("paste", () => {
    setTimeout(() => {
      if (activeRoomCode && !canControlPlayback()) {
        notifyControlDenied();
        return;
      }
      const val = searchInput?.value.trim();
      if (val) loadMediaEmbed(val, true);
    }, 50);
  });

  clearUrlBtn?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
  });

  localFileBanner?.addEventListener("click", () => openLocalFilePicker(true));

  videoStage?.addEventListener("click", (e) => {
    if (e.target.closest("#placeholder-local-file-btn")) {
      if (activeRoomCode && !canControlPlayback()) {
        notifyControlDenied();
        return;
      }
      openLocalFilePicker(false);
    }
  });

  localVideoInput?.addEventListener("change", () => {
    const file = localVideoInput.files?.[0];
    localVideoInput.value = "";
    if (!file) {
      pickingForPartnerPrompt = false;
      return;
    }
    loadLocalVideoFile(file);
  });

  window.addEventListener("beforeunload", revokeActiveObjectUrl);

  playPauseBtn?.addEventListener("click", async () => {
    if (activeRoomCode && !canControlPlayback()) {
      notifyControlDenied();
      return;
    }
    if (!activePlayer && !(isExternalSyncTarget() && extensionDetected)) return;
    clearRemoteSyncLocks();
    if (activePlatform === "YOUTUBE") {
      if (!ytPlayerReady || typeof activePlayer.getPlayerState !== "function") return;
      const state = activePlayer.getPlayerState();
      if (state === YT.PlayerState.PLAYING) activePlayer.pauseVideo();
      else activePlayer.playVideo();
    } else if (activePlatform === "VIMEO") {
      const paused = await activePlayer.getPaused().catch(() => true);
      if (paused) activePlayer.play().catch(() => {});
      else activePlayer.pause().catch(() => {});
    } else if (activePlatform === "SOUNDCLOUD") {
      activePlayer.toggle();
    } else if (activePlayer instanceof HTMLVideoElement) {
      if (activePlayer.paused) activePlayer.play().catch(() => {});
      else activePlayer.pause();
    } else if (isExternalSyncTarget() && extensionDetected) {
      pendingSyncState = null;
      const currentlyPlaying = playPauseBtn?.getAttribute("aria-label") === "Pause";
      const nextAction = currentlyPlaying ? "pause" : "play";
      forwardSyncToExtension(nextAction);
      setPlayPauseIcon(nextAction === "play");
      if (activeRoomCode) {
        socket.emit("sync-video", {
          roomCode: activeRoomCode,
          action: nextAction,
          currentTime: Number.isFinite(lastKnownExtTime) ? lastKnownExtTime : undefined,
        });
      }
    }
  });

  platformBadge?.addEventListener("click", () => {
    if (!activeRoomCode) return;
    socket.emit("request-video-sync", { roomCode: activeRoomCode });
  });

  let isScrubbing = false;
  let timelineScrubReleaseTimer = null;

  const beginTimelineScrub = () => {
    clearTimeout(timelineScrubReleaseTimer);
    isScrubbing = true;
    isDraggingTimeline = true;
    if (isSyncBarHidden) clearTimeout(hideSyncBarTimer);
  };

  const endTimelineScrub = () => {
    clearTimeout(timelineScrubReleaseTimer);
    isScrubbing = false;
    isDraggingTimeline = false;
    if (isSyncBarHidden && !isMouseInSyncBar) scheduleHideSyncBarPeek(350);
  };

  timelineSlider?.addEventListener("pointerdown", beginTimelineScrub);
  timelineSlider?.addEventListener("pointerup", () => {
    clearTimeout(timelineScrubReleaseTimer);
    timelineScrubReleaseTimer = setTimeout(endTimelineScrub, 60);
  });
  timelineSlider?.addEventListener("pointercancel", endTimelineScrub);

  timelineSlider?.addEventListener("input", () => {
    if (!isScrubbing) beginTimelineScrub();
    const maxDur = Number(timelineSlider.max);
    const dur = Number.isFinite(maxDur) && maxDur > 0 ? maxDur : lastKnownDuration > 0 ? lastKnownDuration : 0;
    const rawVal = Number(timelineSlider.value);
    const target = dur > 0 && Number.isFinite(rawVal) ? Math.min(dur, Math.max(0, rawVal)) : 0;
    const pct = dur > 0 ? (target / dur) * 100 : 0;
    timelineSlider.style.setProperty("--timeline-progress", `${pct.toFixed(3)}%`);
    if (timeDisplay) {
      timeDisplay.textContent = `${formatSeconds(target)} / ${formatSeconds(dur)}`;
    }
  });

  timelineSlider?.addEventListener("change", async () => {
    endTimelineScrub();
    if (activeRoomCode && !canControlPlayback()) {
      notifyControlDenied();
      socket.emit("request-video-sync", { roomCode: activeRoomCode });
      return;
    }
    if (!activePlayer && !(isExternalSyncTarget() && extensionDetected)) return;
    const maxDur = Number(timelineSlider.max);
    const sliderDur = Number.isFinite(maxDur) && maxDur > 0 ? maxDur : 0;
    const rawVal = Number(timelineSlider.value);
    if (sliderDur <= 0 && lastKnownDuration <= 0) {
      setTimelineVisual(0, 0);
      return;
    }
    clearRemoteSyncLocks();
    const refDur = sliderDur > 0 ? sliderDur : lastKnownDuration;
    const target = Number.isFinite(rawVal) ? Math.min(refDur, Math.max(0, rawVal)) : 0;
    const pct = refDur > 0 ? target / refDur : 0;
    setTimelineVisual(target, refDur);
    if (activePlatform === "YOUTUBE" && ytPlayerReady && typeof activePlayer.getDuration === "function") {
      const ytDur = activePlayer.getDuration();
      const ytTarget = Number.isFinite(ytDur) && ytDur > 0 ? pct * ytDur : target;
      lastPolledYouTubeTime = ytTarget;
      activePlayer.seekTo(ytTarget, true);
      emitSync("seek", ytTarget);
    } else if (activePlatform === "VIMEO") {
      const dur = await activePlayer.getDuration().catch(() => 0);
      if (dur > 0) {
        const vTarget = pct * dur;
        await activePlayer.setCurrentTime(vTarget).catch(() => {});
        emitSync("seek", vTarget);
      }
    } else if (activePlatform === "SOUNDCLOUD") {
      activePlayer.getDuration((durMs) => {
        if (!Number.isFinite(durMs) || durMs <= 0) return;
        const targetMs = pct * durMs;
        lastKnownScPosSec = targetMs / 1000;
        activePlayer.seekTo(targetMs);
        emitSync("seek", lastKnownScPosSec);
      });
    } else if (activePlayer instanceof HTMLVideoElement && Number.isFinite(activePlayer.duration) && activePlayer.duration > 0) {
      activePlayer.currentTime = pct * activePlayer.duration;
    } else if (isExternalSyncTarget() && extensionDetected && lastKnownDuration > 0) {
      pendingSyncState = null;
      const extTarget = pct * lastKnownDuration;
      lastKnownExtTime = extTarget;
      applyExtensionSyncEffects("seek", extTarget);
      if (activeRoomCode) {
        socket.emit("sync-video", {
          roomCode: activeRoomCode,
          action: "seek",
          currentTime: extTarget,
        });
      }
    }
  });

  function updateSyncedTabBadge() {
    if (!syncedTabStatusBadge) return;
    syncedTabStatusBadge.hidden = !(activeRoomCode && extensionExternalTabOpen);
  }

  let pendingOpenTabListener = null;
  function openUrlInSyncedTab(targetUrl) {
    const safeTarget = sanitizeMediaHttpUrl(targetUrl);
    if (!safeTarget) return;

    clearTimeout(pendingOpenTabTimer);
    if (pendingOpenTabListener) {
      window.removeEventListener("message", pendingOpenTabListener);
      pendingOpenTabListener = null;
    }
    let extensionResponded = false;
    const onExtReply = (evt) => {
      if (evt.origin !== window.location.origin || evt.data?.source !== "JAMMING_SYNC_EXT") return;
      const act = typeof evt.data.action === "string" ? evt.data.action.trim().toLowerCase() : "";
      if (
        act === "tab-opened" ||
        act === "tab-opening" ||
        act === "pong" ||
        evt.data.externalTabOpen === true
      ) {
        extensionResponded = true;
        clearTimeout(pendingOpenTabTimer);
        window.removeEventListener("message", onExtReply);
        if (pendingOpenTabListener === onExtReply) pendingOpenTabListener = null;
      }
    };
    pendingOpenTabListener = onExtReply;
    window.addEventListener("message", onExtReply);

    window.postMessage(
      {
        source: "JAMMING_OPEN_TAB",
        url: safeTarget,
      },
      window.location.origin
    );

    pendingOpenTabTimer = setTimeout(() => {
      window.removeEventListener("message", onExtReply);
      if (pendingOpenTabListener === onExtReply) pendingOpenTabListener = null;
      if (!extensionResponded) {
        window.open(safeTarget, "_blank", "noopener");
      }
    }, 300);

    extensionExternalTabOpen = true;
    updateSyncedTabBadge();
  }

  function hasBuiltInSyncedPlayer() {
    return Boolean(activePlayer && !(activePlayer instanceof HTMLIFrameElement));
  }

  function isExternalSyncTarget() {
    if (hasBuiltInSyncedPlayer()) return false;
    return (
      activeMediaType === "iframe" ||
      activePlayer instanceof HTMLIFrameElement ||
      extensionExternalTabOpen ||
      !activePlayer
    );
  }

  function forwardSyncToExtension(action, currentTime) {
    if (action !== "play" && action !== "pause" && action !== "seek") return;
    const safeTime =
      typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime >= 0
        ? currentTime
        : undefined;
    window.postMessage(
      {
        source: "JAMMING_APP_SYNC",
        action,
        currentTime: safeTime,
      },
      window.location.origin
    );
  }

  function applyExtensionSyncEffects(action, currentTime, { fromRemote = false } = {}) {
    if (fromRemote) {
      extRemoteSyncSuppressUntil = performance.now() + 2200;
    }
    forwardSyncToExtension(action, currentTime);
    if (action === "play" || action === "pause") {
      setPlayPauseIcon(action === "play");
    }
    if (typeof currentTime === "number" && Number.isFinite(currentTime)) {
      lastKnownExtTime = currentTime;
      updateTimelineUI(currentTime, lastKnownDuration > 0 ? lastKnownDuration : 0);
    }
  }

  function getExtensionActionFromSnapshot(playback, snap) {
    if (!playback || typeof playback !== "object") return null;
    const hasPlayingFlag = typeof snap?.isPlaying === "boolean";
    const liveTime = getLiveSnapshotTime(snap);
    const hasTime = typeof liveTime === "number" && Number.isFinite(liveTime);
    if (!hasPlayingFlag && !hasTime) return null;
    const action = snap.isPlaying === true ? "play" : snap.isPlaying === false ? "pause" : "seek";
    return { action, currentTime: hasTime ? liveTime : undefined };
  }

  // --- JAMMING SYNC BROWSER EXTENSION BRIDGE ---
  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin || event.data?.source !== "JAMMING_SYNC_EXT") {
      return;
    }

    extensionDetected = true;
    const rawAction =
      typeof event.data.action === "string" ? event.data.action.trim().toLowerCase() : "";
    if (rawAction === "pong") {
      return;
    }
    if (
      event.data.externalTabOpen === false ||
      rawAction === "tab-closed" ||
      rawAction === "closed" ||
      rawAction === "disconnect"
    ) {
      extensionExternalTabOpen = false;
      updateSyncedTabBadge();
      return;
    }

    if (hasBuiltInSyncedPlayer()) {
      return;
    }

    if (event.data.inPageIframe === true && event.data.externalTabOpen !== true) {
      if (extensionExternalTabOpen) {
        extensionExternalTabOpen = false;
        updateSyncedTabBadge();
      }
    } else if (
      event.data.externalTabOpen === true ||
      rawAction === "tab-opened" ||
      rawAction === "tab-opening"
    ) {
      extensionExternalTabOpen = true;
      updateSyncedTabBadge();
    }
    setIframeSyncHintVisible(false);
    if (rawAction === "tab-opened" || rawAction === "tab-opening") return;

    const rawTime = event.data.currentTime;
    const parsedTime = rawTime === null || rawTime === "" ? NaN : Number(rawTime);
    const hasValidTime = Number.isFinite(parsedTime) && parsedTime >= 0;
    const currentTime = hasValidTime ? parsedTime : undefined;
    const rawDuration = Number(event.data.duration);
    const effectiveDuration =
      Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : lastKnownDuration;
    if (hasValidTime) {
      lastKnownExtTime = parsedTime;
    }

    if (rawAction === "ext-ready" || rawAction === "ready") {
      extBridgeHookReady = true;
      if (typeof event.data.paused === "boolean") {
        setPlayPauseIcon(!event.data.paused);
      }
      if (effectiveDuration > 0 || hasValidTime) {
        updateTimelineUI(
          hasValidTime ? parsedTime : Number.isFinite(lastKnownExtTime) ? lastKnownExtTime : 0,
          effectiveDuration > 0 ? effectiveDuration : 0
        );
      }
      if ((activeMediaType === "iframe" || activePlayer instanceof HTMLIFrameElement) && pendingSyncState) {
        const queued = pendingSyncState;
        pendingSyncState = null;
        const cmd = getExtensionActionFromSnapshot(queued, queued);
        if (cmd) {
          applyExtensionSyncEffects(cmd.action, cmd.currentTime, { fromRemote: true });
        }
      }
      return;
    }

    extBridgeHookReady = true;

    if (rawAction === "play" || rawAction === "pause" || rawAction === "seek") {
      const isUserInitiated = event.data.userInitiated === true;
      const shouldSuppressEcho =
        !isUserInitiated &&
        (performance.now() < extRemoteSyncSuppressUntil ||
          ((activeMediaType === "iframe" || activePlayer instanceof HTMLIFrameElement) &&
            pendingSyncState !== null));
      if (isUserInitiated) {
        extRemoteSyncSuppressUntil = 0;
        pendingSyncState = null;
      } else if (!shouldSuppressEcho) {
        pendingSyncState = null;
      }
      if (!shouldSuppressEcho && activeRoomCode && canControlPlayback()) {
        socket.emit("sync-video", {
          roomCode: activeRoomCode,
          action: rawAction,
          currentTime,
        });
      }
      if (!shouldSuppressEcho) {
        if (rawAction === "play" || rawAction === "pause") {
          setPlayPauseIcon(rawAction === "play");
        } else if (typeof event.data.paused === "boolean") {
          setPlayPauseIcon(!event.data.paused);
        }
        if (effectiveDuration > 0 || hasValidTime) {
          updateTimelineUI(
            hasValidTime ? parsedTime : Number.isFinite(lastKnownExtTime) ? lastKnownExtTime : 0,
            effectiveDuration > 0 ? effectiveDuration : 0
          );
        }
      }
    } else if (rawAction === "timeupdate") {
      if (effectiveDuration > 0) {
        lastKnownDuration = effectiveDuration;
      }
      if (!((activeMediaType === "iframe" || activePlayer instanceof HTMLIFrameElement) && pendingSyncState)) {
        if (typeof event.data.paused === "boolean") {
          setPlayPauseIcon(!event.data.paused);
        }
        if (effectiveDuration > 0 || hasValidTime) {
          updateTimelineUI(
            hasValidTime ? parsedTime : Number.isFinite(lastKnownExtTime) ? lastKnownExtTime : 0,
            effectiveDuration > 0 ? effectiveDuration : 0
          );
        }
      }
    }
  });

  // --- OPTIONAL ELECTRON DESKTOP / ANDROID BRIDGE ---
  if (window.JammingNativeBridge) {
    extensionDetected = true;
    let isPlayerIsolated = true;
    if (toggleIsolateBtn && typeof window.JammingNativeBridge.setIsolation === "function") {
      const renderIsolateBtn = () => {
        toggleIsolateBtn.textContent = isPlayerIsolated ? "Full Page" : "Isolate";
        toggleIsolateBtn.title = isPlayerIsolated
          ? "Unhide full webpage (pick episode / switch server)"
          : "Isolate video player edge-to-edge";
        toggleIsolateBtn.setAttribute("aria-pressed", isPlayerIsolated ? "true" : "false");
        toggleIsolateBtn.classList.toggle("active", !isPlayerIsolated);
      };
      toggleIsolateBtn.hidden = false;
      renderIsolateBtn();
      toggleIsolateBtn.addEventListener("click", () => {
        isPlayerIsolated = !isPlayerIsolated;
        renderIsolateBtn();
        window.JammingNativeBridge.setIsolation?.(isPlayerIsolated);
      });
    }
    window.JammingNativeBridge.onVideoEvent?.((payload) => {
      if (!payload || typeof payload !== "object") return;
      window.postMessage(
        {
          source: "JAMMING_SYNC_EXT",
          ...payload,
        },
        window.location.origin
      );
    });
    window.addEventListener("message", (event) => {
      if (event.origin !== window.location.origin) return;
      const src = event.data?.source;
      if (src === "JAMMING_APP_SYNC") {
        window.JammingNativeBridge.sendSyncCommand?.({
          action: event.data.action,
          currentTime: event.data.currentTime,
        });
      } else if (src === "JAMMING_RESET_SYNC_TAB") {
        window.JammingNativeBridge.resetSyncTarget?.();
      } else if (src === "JAMMING_APP_PING" || src === "JAMMING_EXT_PING") {
        window.postMessage(
          { source: "JAMMING_SYNC_EXT", action: "pong", extensionActive: true },
          window.location.origin
        );
      }
    });
  }

  window.postMessage({ source: "JAMMING_APP_PING" }, window.location.origin);

  // --- INCOMING PARTNER VIDEO SYNC ---
  socket.on("queue-updated", ({ roomCode, queue } = {}) => {
    if (!activeRoomCode || (roomCode && roomCode !== activeRoomCode)) return;
    queueAutoAdvanceInFlight = false;
    clearTimeout(queueAutoAdvanceResetTimer);
    roomQueue = Array.isArray(queue) ? queue : [];
    renderRoomQueue();
  });

  socket.on("queue-error", ({ roomCode, error } = {}) => {
    if (roomCode && activeRoomCode && roomCode !== activeRoomCode) return;
    if (error) showGlobalToast(error, 3200);
  });

  socket.on("video-synced", async ({ action, url, type, mediaType, currentTime, isPlaying, updatedAt, serverTime } = {}) => {
    if (action === "load" && url) {
      const incomingType = typeof (type || mediaType) === "string" ? (type || mediaType).trim() : null;
      const loadSnap =
        typeof isPlaying === "boolean" || typeof currentTime === "number"
          ? makePlaybackSnapshot({ isPlaying, currentTime, updatedAt, serverTime })
          : null;
      if (searchInput) searchInput.value = url;
      loadMediaEmbed(url, false, loadSnap, incomingType);
      return;
    }

    let adjustedTime = currentTime;
    if (
      action === "play" &&
      typeof currentTime === "number" &&
      typeof serverTime === "number" &&
      typeof updatedAt === "number"
    ) {
      adjustedTime = currentTime + Math.max(0, (serverTime - updatedAt) / 1000);
    }

    if ((action === "play" || action === "pause" || action === "seek") && isExternalSyncTarget()) {
      if ((activeMediaType === "iframe" || activePlayer instanceof HTMLIFrameElement) && (pendingSyncState || !extBridgeHookReady)) {
        updatePendingSyncState(action, adjustedTime);
      }
      applyExtensionSyncEffects(action, adjustedTime, { fromRemote: true });
    }

    if (!activePlayer || !isActivePlayerReady()) {
      if (action === "play" || action === "pause" || action === "seek") {
        updatePendingSyncState(action, adjustedTime);
      }
      return;
    }

    await applyRemoteSync({ action, currentTime: adjustedTime });
  });

  socket.on("control-denied", ({ roomCode } = {}) => {
    if (!activeRoomCode || (roomCode && roomCode !== activeRoomCode)) return;
    notifyControlDenied("Only the host or granted controllers can control playback.");
    socket.emit("request-video-sync", { roomCode: activeRoomCode });
  });

  socket.on("room-join-error", ({ error } = {}) => {
    showGlobalToast(error || "Could not join room.", 4000);
    resetRoomView(false);
    navigateTo("/");
  });

  socket.on("local-video-selected", ({ roomId, roomCode, fileName, userName, fromUserId } = {}) => {
    const targetRoom = roomCode || roomId;
    if (!activeRoomCode || (targetRoom && targetRoom !== activeRoomCode)) return;
    if (fromUserId && currentUser?.userId && fromUserId === currentUser.userId) return;
    const cleanFile = typeof fileName === "string" ? fileName.trim() : "";
    if (!cleanFile) return;

    const cleanUser = typeof userName === "string" && userName.trim() ? userName.trim() : "Partner";
    if (activeMediaType === "local" && currentLocalFileName === cleanFile) {
      hideLocalFileBanner();
      showGlobalToast(`${cleanUser} loaded local file: ${cleanFile}`);
      return;
    }

    partnerLocalFile = { fileName: cleanFile, userName: cleanUser };
    showLocalFileBanner(cleanFile, cleanUser);
  });

  socket.on("video-state", async ({ roomCode, mediaUrl, mediaType, type, localFileName, localFileBy, playback, queue, forceSeek } = {}) => {
    if (!activeRoomCode || (roomCode && roomCode !== activeRoomCode)) return;

    if (Array.isArray(queue)) {
      queueAutoAdvanceInFlight = false;
      clearTimeout(queueAutoAdvanceResetTimer);
      roomQueue = queue;
      renderRoomQueue();
    }

    const cleanUrl = typeof mediaUrl === "string" ? mediaUrl.trim() : "";
    const canonicalIncoming = sanitizeMediaHttpUrl(cleanUrl) || cleanUrl;
    const incomingType = typeof (type || mediaType) === "string" ? (type || mediaType).trim() : null;
    if (!cleanUrl) {
      if (incomingType === "local") {
        const snap = makePlaybackSnapshot(playback);
        if (activeMediaType === "local" && activePlayer instanceof HTMLVideoElement) {
          if (!isActivePlayerReady()) {
            pendingSyncState = snap;
            return;
          }
          await syncPlayerToSnapshot(snap, { forceSeek: Boolean(forceSeek) });
        } else if (localFileName) {
          partnerLocalFile = {
            fileName: String(localFileName).trim(),
            userName: String(localFileBy || "Partner").trim() || "Partner",
          };
          pendingSyncState = snap;
          showLocalFileBanner(partnerLocalFile.fileName, partnerLocalFile.userName);
        }
        return;
      }
      if (currentMediaUrl || activeMediaType === "local") {
        mediaLoadSeq++;
        pendingSyncState = null;
        destroyActivePlayer();
        if (searchInput) searchInput.value = "";
      }
      const extCmd = getExtensionActionFromSnapshot(playback, makePlaybackSnapshot(playback));
      if (
        extCmd &&
        isExternalSyncTarget() &&
        (extensionExternalTabOpen ||
          Boolean(forceSeek) ||
          extCmd.action === "play" ||
          (typeof extCmd.currentTime === "number" && extCmd.currentTime > 0))
      ) {
        applyExtensionSyncEffects(extCmd.action, extCmd.currentTime, { fromRemote: true });
      }
      return;
    }

    const snap = makePlaybackSnapshot(playback);
    if ((cleanUrl !== currentMediaUrl && canonicalIncoming !== currentMediaUrl) || !activePlayer) {
      if (searchInput) searchInput.value = cleanUrl;
      const targetType = (incomingType || parseMediaUrl(cleanUrl, incomingType)?.type || "").toLowerCase();
      const extCmd = getExtensionActionFromSnapshot(playback, snap);
      loadMediaEmbed(cleanUrl, false, snap, incomingType);
      if (
        extCmd &&
        (targetType === "iframe" ||
          activeMediaType === "iframe" ||
          activePlayer instanceof HTMLIFrameElement ||
          extensionExternalTabOpen)
      ) {
        applyExtensionSyncEffects(extCmd.action, extCmd.currentTime, { fromRemote: true });
      }
      return;
    }

    if (isExternalSyncTarget()) {
      const extCmd = getExtensionActionFromSnapshot(playback, snap);
      if (extCmd) {
        if ((activeMediaType === "iframe" || activePlayer instanceof HTMLIFrameElement) && (pendingSyncState || !extBridgeHookReady)) {
          pendingSyncState = snap;
        }
        applyExtensionSyncEffects(extCmd.action, extCmd.currentTime, { fromRemote: true });
      }
    }

    if (!isActivePlayerReady()) {
      pendingSyncState = snap;
      return;
    }

    await syncPlayerToSnapshot(snap, { forceSeek: Boolean(forceSeek) });
  });

  // =========================================================================
  // 6. REAL-TIME 2-PERSON WEBRTC VIDEO & VOICE CALL
  // =========================================================================
  const RTC_CONFIG = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
    ],
  };

  function showCallStatus(msg, isError = false, durationMs = 4500) {
    if (!callStatusMsg) return;
    clearTimeout(callStatusTimer);
    if (!msg) {
      callStatusMsg.textContent = "";
      callStatusMsg.classList.remove("show", "error");
      return;
    }
    callStatusMsg.textContent = msg;
    callStatusMsg.classList.toggle("error", Boolean(isError));
    callStatusMsg.classList.add("show");
    if (durationMs > 0) {
      callStatusTimer = setTimeout(() => {
        callStatusMsg.classList.remove("show", "error");
        callStatusMsg.textContent = "";
      }, durationMs);
    }
  }

  function hasLocalCallActive() {
    return isVideoOn || isMicOn;
  }

  function hasLiveLocalVideoTrack(stream) {
    return Boolean(
      stream &&
        stream.getVideoTracks().some((t) => t.readyState === "live" && t.enabled)
    );
  }

  function getPeerAudioBin() {
    if (roomPeerAudioBin && document.body.contains(roomPeerAudioBin)) {
      return roomPeerAudioBin;
    }
    const el = document.createElement("div");
    el.id = "room-peer-audio-bin";
    el.hidden = true;
    document.body.appendChild(el);
    roomPeerAudioBin = el;
    return el;
  }

  function hasPeerLiveVideo(userId) {
    if (!userId) return false;
    const entry = roomPeerConnections.get(userId);
    if (!entry?.stream) return false;
    return entry.stream.getVideoTracks().some((track) => {
      if (track.readyState !== "live" || !track.enabled || track.muted) return false;
      if (entry.pc) {
        const transceiver = entry.pc
          .getTransceivers()
          .find((tr) => tr.receiver?.track === track);
        if (
          transceiver &&
          (transceiver.currentDirection === "inactive" ||
            transceiver.currentDirection === "stopped")
        ) {
          return false;
        }
      }
      return true;
    });
  }

  function hasLiveRemoteVideoTrack() {
    if (partnerUserId && roomPeerConnections.has(partnerUserId)) {
      return hasPeerLiveVideo(partnerUserId);
    }
    if (!remoteStream) return false;
    return remoteStream.getVideoTracks().some((track) => {
      if (track.readyState !== "live" || !track.enabled || track.muted) return false;
      if (peerConnection) {
        const transceiver = peerConnection
          .getTransceivers()
          .find((tr) => tr.receiver?.track === track);
        if (
          transceiver &&
          (transceiver.currentDirection === "inactive" ||
            transceiver.currentDirection === "stopped")
        ) {
          return false;
        }
      }
      return true;
    });
  }

  function bindAutoplayUnlock() {
    if (autoplayUnlockBound) return;
    autoplayUnlockBound = true;
    const unlock = () => {
      autoplayUnlockBound = false;
      syncRemoteAudioSettings();
      const activeAudioVid = getActiveRemoteAudioElement();
      activeAudioVid?.play().catch(() => {});
      roomPeerConnections.forEach((entry) => {
        if (entry.audioEl && !entry.audioEl.muted) {
          entry.audioEl.play?.().catch(() => {});
        }
      });
      showCallStatus("");
    };
    document.addEventListener("pointerdown", unlock, { once: true });
  }

  function getActiveRemoteAudioElement() {
    if (
      isCinemaActive() &&
      !hideCinemaRemoteBubble &&
      cinemaCallBubble?.classList.contains("active")
    ) {
      return cinemaRemoteVideo;
    }
    return remoteVideo;
  }

  function syncRemoteAudioSettings() {
    const activeAudioVid = getActiveRemoteAudioElement();
    [remoteVideo, cinemaRemoteVideo].forEach((vid) => {
      if (!vid) return;
      vid.volume = 1;
      vid.muted = vid !== activeAudioVid;
    });
    roomPeerConnections.forEach((entry, uid) => {
      if (!entry.audioEl) return;
      entry.audioEl.volume = 1;
      entry.audioEl.muted = uid === partnerUserId;
    });
  }

  // --- Dynamic Video Aspect Ratio + Room-Wide Call Ring Banner ---
  const roomCallRingBanner = document.getElementById("room-call-ring-banner");
  const roomCallRingAvatar = document.getElementById("room-call-ring-avatar");
  const roomCallRingTitle = document.getElementById("room-call-ring-title");
  const roomCallRingText = document.getElementById("room-call-ring-text");
  const roomCallRingJoinBtn = document.getElementById("room-call-ring-join-btn");
  const roomCallRingDismissBtn = document.getElementById("room-call-ring-dismiss-btn");
  let activeRoomCallRing = null;
  let lastIncomingCallChimeAt = 0;

  function applyVideoNaturalAspectRatio(videoEl, containerEl, fallback = "4 / 3") {
    if (!videoEl || !containerEl) return;
    const vw = Number(videoEl.videoWidth) || 0;
    const vh = Number(videoEl.videoHeight) || 0;
    if (vw > 0 && vh > 0) {
      const ratio = vw / vh;
      const clamped = Math.max(0.5, Math.min(2.4, ratio));
      const nextAspect = clamped === ratio ? `${vw} / ${vh}` : `${clamped.toFixed(3)} / 1`;
      containerEl.style.setProperty("--call-aspect", nextAspect);
    } else if (fallback) {
      containerEl.style.setProperty("--call-aspect", fallback);
    }
  }

  function bindVideoAspectRatio(videoEl, containerEl, fallback = "4 / 3") {
    if (!videoEl || !containerEl) return;
    const update = () => applyVideoNaturalAspectRatio(videoEl, containerEl, fallback);
    if (!videoEl.dataset.aspectBound) {
      videoEl.dataset.aspectBound = "1";
      videoEl.addEventListener("loadedmetadata", update);
      videoEl.addEventListener("resize", update);
    }
    update();
  }

  // Bind natural aspect ratio updates to Watch Together / Cinema call tiles too
  bindVideoAspectRatio(localVideo, localCallTile?.querySelector(".call-avatar-wrap"), "4 / 3");
  bindVideoAspectRatio(remoteVideo, remoteCallTile?.querySelector(".call-avatar-wrap"), "4 / 3");
  bindVideoAspectRatio(cinemaLocalVideo, cinemaLocalBubble, "4 / 3");
  bindVideoAspectRatio(cinemaRemoteVideo, cinemaCallBubble, "4 / 3");

  function playIncomingRingChimeOnce() {
    const now = Date.now();
    if (now - lastIncomingCallChimeAt < 1500) return;
    lastIncomingCallChimeAt = now;
    if (!isDndActive() && !appSettings.muteAllSounds && appSettings.incomingCallSound !== false) {
      try {
        playNotificationSound("call");
      } catch (_) {}
    }
  }

  function hideRoomCallRingBanner() {
    activeRoomCallRing = null;
    if (roomCallRingBanner) roomCallRingBanner.hidden = true;
  }

  function showRoomCallRingBanner({ roomId, callerId, callerName, callerAvatar, callType } = {}) {
    if (!roomCallRingBanner || !activeRoomCode) return;
    if (roomId && roomId !== activeRoomCode) return;
    if (callerId && currentUser?.userId && callerId === currentUser.userId) return;
    if (typeof hasLocalCallActive === "function" && hasLocalCallActive()) return;

    const safeName = String(callerName || "Someone").trim() || "Someone";
    const safeType = callType === "video" ? "video" : "voice";
    activeRoomCallRing = { roomId: roomId || activeRoomCode, callerId, callerName: safeName, callType: safeType };
    if (roomCallRingAvatar) roomCallRingAvatar.src = resolveAssetSrc(callerAvatar, "img/dev.jpg");
    if (roomCallRingTitle) roomCallRingTitle.textContent = `${safeName} is calling`;
    if (roomCallRingText) {
      roomCallRingText.textContent = `${safeName} is ringing a ${safeType} call in the room`;
    }
    roomCallRingBanner.hidden = false;
    playIncomingRingChimeOnce();
  }

  roomCallRingDismissBtn?.addEventListener("click", () => {
    hideRoomCallRingBanner();
  });

  roomCallRingJoinBtn?.addEventListener("click", async () => {
    const ringInfo = activeRoomCallRing;
    hideRoomCallRingBanner();
    if (typeof isHubModeActive === "function" && isHubModeActive()) {
      window.__jammingRoomHub?.openDrawer?.("call", true);
    }
    const wantVideo = ringInfo?.callType === "video";
    if (!isMicOn) {
      await toggleLocalMedia("audio");
    }
    if (wantVideo && !isVideoOn) {
      await toggleLocalMedia("video");
    }
  });

  function syncAllRoomPeerMedia() {
    const pinnedEntry = partnerUserId ? roomPeerConnections.get(partnerUserId) : null;
    const nextPinnedStream = pinnedEntry?.stream || null;
    remoteStream = nextPinnedStream;
    peerConnection = pinnedEntry?.pc || null;

    if (remoteVideo && remoteVideo.srcObject !== nextPinnedStream) {
      remoteVideo.srcObject = nextPinnedStream;
    }
    if (cinemaRemoteVideo && cinemaRemoteVideo.srcObject !== nextPinnedStream) {
      cinemaRemoteVideo.srcObject = nextPinnedStream;
    }

    if (nextPinnedStream) {
      [remoteVideo, cinemaRemoteVideo].filter(Boolean).forEach((vid) => {
        const p = vid.play?.();
        if (p && typeof p.catch === "function") {
          p.catch((err) => {
            if (err?.name === "NotAllowedError" && vid === getActiveRemoteAudioElement()) {
              showCallStatus("Participant in call — click anywhere to enable audio", false, 0);
              bindAutoplayUnlock();
            }
          });
        }
      });
    }

    roomPeerConnections.forEach((entry, uid) => {
      const hasAudio = Boolean(
        entry.stream && entry.stream.getAudioTracks().some((t) => t.readyState === "live")
      );
      if (uid === partnerUserId || !hasAudio) {
        if (entry.audioEl) {
          entry.audioEl.muted = true;
          if (!hasAudio) entry.audioEl.srcObject = null;
        }
        return;
      }
      if (!entry.audioEl) {
        const audio = document.createElement("audio");
        audio.autoplay = true;
        audio.playsInline = true;
        getPeerAudioBin().appendChild(audio);
        entry.audioEl = audio;
      }
      if (entry.audioEl.srcObject !== entry.stream) {
        entry.audioEl.srcObject = entry.stream;
      }
      entry.audioEl.muted = false;
      entry.audioEl.volume = 1;
      const p = entry.audioEl.play?.();
      if (p && typeof p.catch === "function") {
        p.catch((err) => {
          if (err?.name === "NotAllowedError") {
            showCallStatus("Participant in call — click anywhere to enable audio", false, 0);
            bindAutoplayUnlock();
          }
        });
      }
    });

    syncRemoteAudioSettings();
  }

  function emitMicStatus() {
    if (!activeRoomCode || !currentUser) return;
    socket.emit("mic-status", {
      roomCode: activeRoomCode,
      from: currentUser.userId,
      isMicMuted: !isMicOn,
    });
  }

  function updateCallUI() {
    const localActive = hasLocalCallActive();
    const pinnedEntry = partnerUserId ? roomPeerConnections.get(partnerUserId) : null;
    const hasRemoteStream = Boolean(
      pinnedEntry?.stream &&
        pinnedEntry.stream.getTracks().some((t) => t.readyState === "live" && !t.muted)
    );
    const anyRemoteCaller = roomActiveCallers.size > 0;
    const partnerActive = partnerInCall || hasRemoteStream;
    const anyCallActive = localActive || partnerActive || anyRemoteCaller;
    const localHasVideo = isVideoOn && hasLiveLocalVideoTrack(localStream);
    const remoteHasVideo = hasLiveRemoteVideoTrack();
    const anyHasVideo = localHasVideo || remoteHasVideo;

    roomParticipants?.classList.toggle("call-active", anyCallActive);
    roomParticipants?.classList.toggle("has-any-video", anyHasVideo);
    localCallTile?.classList.toggle("has-video", localHasVideo);
    localCallTile?.classList.toggle("mic-muted", !isMicOn);
    const localShowingScreen = Boolean(typeof hubIsScreenSharing !== "undefined" && hubIsScreenSharing);
    localVideo?.classList.toggle("is-screen-share", localShowingScreen);
    cinemaLocalVideo?.classList.toggle("is-screen-share", localShowingScreen);

    if (!localHasVideo) hideCinemaLocalBubble = false;
    if (!remoteHasVideo) hideCinemaRemoteBubble = false;

    if (remoteCallTile) {
      remoteCallTile.classList.toggle("in-call", partnerActive);
      remoteCallTile.classList.toggle("has-video", remoteHasVideo);
      remoteCallTile.classList.toggle("mic-muted", Boolean(partnerUserId && isPartnerMicMuted));
    }

    callControlsBar?.classList.toggle("in-call", anyCallActive);
    if (videoCallToggleBtn) {
      videoCallToggleBtn.classList.toggle("active", isVideoOn);
      videoCallToggleBtn.setAttribute("aria-pressed", String(isVideoOn));
      videoCallToggleBtn.title = isVideoOn ? "Turn Off Camera" : "Turn On Camera";
      videoCallToggleBtn.setAttribute(
        "aria-label",
        isVideoOn ? "Turn Off Camera" : "Turn On Camera"
      );
    }

    if (micToggleBtn) {
      micToggleBtn.classList.toggle("active", isMicOn);
      micToggleBtn.classList.toggle("muted", !isMicOn);
      micToggleBtn.setAttribute("aria-pressed", String(isMicOn));
      micToggleBtn.title = isMicOn ? "Turn Off Microphone" : "Turn On Microphone";
      micToggleBtn.setAttribute(
        "aria-label",
        isMicOn ? "Turn Off Microphone" : "Turn On Microphone"
      );
    }

    if (cinemaCallBubble) {
      const showBubble = isCinemaActive() && remoteHasVideo;
      const bubbleHidden = showBubble && hideCinemaRemoteBubble;
      cinemaCallBubble.classList.toggle("active", showBubble);
      cinemaCallBubble.classList.toggle("hidden-bubble", bubbleHidden);
      cinemaCallBubble.classList.toggle("has-video", remoteHasVideo);
      cinemaCallBubble.classList.toggle("mic-muted", Boolean(partnerUserId && isPartnerMicMuted));
      if (showBubble && !bubbleHidden && remoteHasVideo) {
        cinemaRemoteVideo?.play?.().catch(() => {});
      }
      if ((bubbleHidden || !showBubble) && hasRemoteStream) {
        remoteVideo?.play?.().catch(() => {});
      }
    }

    if (cinemaLocalBubble) {
      const showLocalBubble = isCinemaActive() && localHasVideo;
      const localBubbleHidden = showLocalBubble && hideCinemaLocalBubble;
      cinemaLocalBubble.classList.toggle("active", showLocalBubble);
      cinemaLocalBubble.classList.toggle("hidden-bubble", localBubbleHidden);
      cinemaLocalBubble.classList.toggle("has-video", localHasVideo);
      cinemaLocalBubble.classList.toggle("mic-muted", !isMicOn);
      if (showLocalBubble && !localBubbleHidden && localHasVideo) {
        cinemaLocalVideo?.play?.().catch(() => {});
      }
    }

    const anyBubbleHidden =
      (hideCinemaRemoteBubble && remoteHasVideo) || (hideCinemaLocalBubble && localHasVideo);
    if (restoreBubblesPill) {
      restoreBubblesPill.hidden = !(isCinemaActive() && anyBubbleHidden);
    }
    if (showVideoBubblesBtn) {
      showVideoBubblesBtn.hidden = !anyBubbleHidden;
    }

    syncRemoteAudioSettings();
    syncChatTopOffset();
    if (typeof syncHubCallDrawerUI === "function") syncHubCallDrawerUI();
  }

  function attachRemoteStream(stream) {
    if (stream && partnerUserId && roomPeerConnections.has(partnerUserId)) {
      syncAllRoomPeerMedia();
      return;
    }
    syncAllRoomPeerMedia();
  }

  function isPolitePeer(fromUserId, fromSocketId) {
    const myId = String(currentUser?.userId || "");
    const otherId = String(fromUserId || partnerUserId || "");
    if (myId && otherId && myId !== otherId) {
      return myId < otherId;
    }
    const mySock = String(socket.id || "");
    const otherSock = String(fromSocketId || partnerSocketId || "");
    if (mySock && otherSock && mySock !== otherSock) {
      return mySock < otherSock;
    }
    return true;
  }

  function addLocalTracksToPeerEntry(entry) {
    const pc = entry?.pc;
    if (!pc || !localStream) return;
    const sentTrackIds = new Set(
      pc.getSenders().map((s) => s.track?.id).filter(Boolean)
    );
    localStream.getTracks().forEach((track) => {
      if (!sentTrackIds.has(track.id)) {
        pc.addTrack(track, localStream);
      }
    });
  }

  async function flushPendingIceCandidates(entry) {
    const pc = entry?.pc;
    if (!pc || !pc.remoteDescription || !pc.remoteDescription.type) return;
    while (entry.pendingIceCandidates.length > 0) {
      const candidate = entry.pendingIceCandidates.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        if (!entry.ignoreOffer) console.error("Error adding queued ICE candidate:", err);
      }
    }
  }

  function enqueueRtcSignal(entry, fn) {
    const pc = entry?.pc;
    if (!pc) return Promise.resolve();
    const next = (entry._sigQueue || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (
          !activeRoomCode ||
          roomPeerConnections.get(entry.remoteUserId) !== entry ||
          pc.signalingState === "closed"
        ) {
          return;
        }
        await fn(entry);
      });
    entry._sigQueue = next;
    return next;
  }

  async function runPendingNegotiation(entry) {
    const pc = entry?.pc;
    if (!entry?.pendingRenegotiation || !activeRoomCode || !pc) return;
    if (roomPeerConnections.get(entry.remoteUserId) !== entry) return;
    if (pc.signalingState !== "stable" || entry.makingOffer) return;
    entry.pendingRenegotiation = false;
    await pc.onnegotiationneeded?.();
  }

  function closeSingleRoomPeer(remoteUserId) {
    const entry = roomPeerConnections.get(remoteUserId);
    if (!entry) return;
    roomPeerConnections.delete(remoteUserId);
    if (entry.pc) {
      entry.pc.onicecandidate = null;
      entry.pc.onnegotiationneeded = null;
      entry.pc.ontrack = null;
      entry.pc.onconnectionstatechange = null;
      entry.pc.oniceconnectionstatechange = null;
      try { entry.pc.close(); } catch (_) {}
      entry.pc = null;
    }
    if (entry.stream) {
      entry.stream.getTracks().forEach((track) => {
        try { track.stop(); } catch (_) {}
      });
      entry.stream = null;
    }
    if (entry.audioEl) {
      entry.audioEl.srcObject = null;
      try { entry.audioEl.remove(); } catch (_) {}
      entry.audioEl = null;
    }
    if (remoteUserId === partnerUserId) {
      peerConnection = null;
      remoteStream = null;
      partnerInCall = false;
      hideCinemaRemoteBubble = false;
      remoteBubbleController?.resetPosition();
    }
  }

  function closePeerConnectionOnly() {
    Array.from(roomPeerConnections.keys()).forEach((uid) => closeSingleRoomPeer(uid));
    peerConnection = null;
    remoteStream = null;
    wasPeerConnected = false;
    makingOffer = false;
    ignoreOffer = false;
    pendingRenegotiation = false;
    pendingIceCandidates = [];
  }

  function ensureRoomPeerEntry(remoteUserId, remoteSocketId = "") {
    if (!remoteUserId || remoteUserId === currentUser?.userId) return null;
    let entry = roomPeerConnections.get(remoteUserId);
    if (entry && entry.pc && entry.pc.signalingState !== "closed") {
      if (remoteSocketId) entry.remoteSocketId = remoteSocketId;
      if (remoteUserId === partnerUserId) {
        peerConnection = entry.pc;
        partnerSocketId = entry.remoteSocketId || partnerSocketId;
      }
      return entry;
    }

    const pc = new RTCPeerConnection(RTC_CONFIG);
    entry = {
      remoteUserId,
      remoteSocketId: remoteSocketId || roomActiveCallers.get(remoteUserId)?.socketId || "",
      pc,
      stream: null,
      audioEl: null,
      makingOffer: false,
      ignoreOffer: false,
      pendingRenegotiation: false,
      pendingIceCandidates: [],
      _sigQueue: Promise.resolve(),
    };
    roomPeerConnections.set(remoteUserId, entry);

    if (remoteUserId === partnerUserId) {
      peerConnection = pc;
      if (entry.remoteSocketId) partnerSocketId = entry.remoteSocketId;
    }

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !activeRoomCode || roomPeerConnections.get(remoteUserId) !== entry) return;
      socket.emit("webrtc-ice-candidate", {
        roomCode: activeRoomCode,
        candidate,
        from: currentUser?.userId || "",
        fromSocketId: socket.id,
        toUserId: entry.remoteUserId,
        toSocketId: entry.remoteSocketId || undefined,
      });
    };

    pc.onnegotiationneeded = () => {
      return enqueueRtcSignal(entry, async () => {
        if (pc.signalingState !== "stable" || entry.makingOffer) {
          entry.pendingRenegotiation = true;
          return;
        }
        try {
          entry.makingOffer = true;
          const offer = await pc.createOffer();
          if (roomPeerConnections.get(remoteUserId) !== entry || pc.signalingState !== "stable") {
            entry.pendingRenegotiation = true;
            return;
          }
          await pc.setLocalDescription(offer);
          socket.emit("webrtc-offer", {
            roomCode: activeRoomCode,
            offer: pc.localDescription,
            from: currentUser?.userId || "",
            fromSocketId: socket.id,
            toUserId: entry.remoteUserId,
            toSocketId: entry.remoteSocketId || undefined,
          });
        } catch (err) {
          console.error("WebRTC negotiation error:", err);
        } finally {
          entry.makingOffer = false;
          runPendingNegotiation(entry);
        }
      });
    };

    pc.ontrack = (event) => {
      if (roomPeerConnections.get(remoteUserId) !== entry) return;
      const incomingStream = event.streams?.[0];
      if (incomingStream) {
        entry.stream = incomingStream;
      } else if (event.track) {
        if (!entry.stream) entry.stream = new MediaStream();
        if (!entry.stream.getTracks().some((t) => t.id === event.track.id)) {
          entry.stream.addTrack(event.track);
        }
      }
      if (entry.stream) {
        entry.stream.onremovetrack = () => {
          syncAllRoomPeerMedia();
          if (currentRoomState) renderRoomParticipantsPopover(currentRoomState);
          updateCallUI();
        };
      }
      if (event.track) {
        event.track.onunmute = () => {
          if (event.track.kind === "video" && !pinnedUserId && currentRoomState) {
            updateParticipantsBar(currentRoomState);
            return;
          }
          syncAllRoomPeerMedia();
          if (currentRoomState) renderRoomParticipantsPopover(currentRoomState);
          updateCallUI();
        };
        event.track.onmute = () => {
          if (currentRoomState) renderRoomParticipantsPopover(currentRoomState);
          updateCallUI();
        };
        event.track.onended = () => {
          if (currentRoomState) renderRoomParticipantsPopover(currentRoomState);
          updateCallUI();
        };
      }
      if (!pinnedUserId && event.track?.kind === "video" && currentRoomState) {
        updateParticipantsBar(currentRoomState);
      } else {
        if (remoteUserId === partnerUserId) {
          partnerInCall = true;
        }
        syncAllRoomPeerMedia();
        if (currentRoomState) renderRoomParticipantsPopover(currentRoomState);
        updateCallUI();
      }
    };

    pc.onconnectionstatechange = () => {
      if (roomPeerConnections.get(remoteUserId) !== entry) return;
      if (pc.connectionState === "connected") {
        wasPeerConnected = true;
      } else if (pc.connectionState === "failed" && hasLocalCallActive() && typeof pc.restartIce === "function") {
        try {
          pc.restartIce();
        } catch (_) {}
      }
    };

    return entry;
  }

  function syncAllRoomPeerOffers() {
    if (!activeRoomCode || !hasLocalCallActive() || !localStream) return;
    const targets = new Map();
    if (Array.isArray(currentRoomState?.participants)) {
      currentRoomState.participants.forEach((p) => {
        if (p?.userId && p.userId !== currentUser?.userId) {
          targets.set(p.userId, roomActiveCallers.get(p.userId)?.socketId || "");
        }
      });
    }
    roomActiveCallers.forEach((caller, uid) => {
      if (uid && uid !== currentUser?.userId) {
        targets.set(uid, caller.socketId || targets.get(uid) || "");
      }
    });
    targets.forEach((sockId, uid) => {
      const entry = ensureRoomPeerEntry(uid, sockId);
      if (entry) addLocalTracksToPeerEntry(entry);
    });
  }

  async function toggleLocalMedia(kind) {
    const isVideo = kind === "video";
    if (!activeRoomCode || !currentUser) return;
    if (isVideo ? isTogglingVideo : isTogglingMic) return;

    const currentlyOn = isVideo ? isVideoOn : isMicOn;
    const toggleBtn = isVideo ? videoCallToggleBtn : micToggleBtn;

    if (currentlyOn) {
      if (localStream) {
        localStream
          .getTracks()
          .filter((t) => t.kind === kind)
          .forEach((track) => {
            try { track.stop(); } catch (_) {}
            try { localStream.removeTrack(track); } catch (_) {}
          });
      }

      roomPeerConnections.forEach((entry) => {
        if (!entry.pc) return;
        entry.pc.getSenders().forEach((sender) => {
          if (sender.track?.kind === kind) {
            try { entry.pc.removeTrack(sender); } catch (_) {}
          }
        });
      });

      if (isVideo) isVideoOn = false;
      else {
        isMicOn = false;
        emitMicStatus();
      }

      if (!hasLocalCallActive()) {
        if (localStream) {
          localStream.getTracks().forEach((t) => {
            try { t.stop(); } catch (_) {}
          });
          localStream = null;
        }
        [localVideo, cinemaLocalVideo].forEach((vid) => {
          if (vid) vid.srcObject = null;
        });
        hideCinemaLocalBubble = false;
        needsCallResync = false;
        socket.emit("webrtc-call-end", {
          roomCode: activeRoomCode,
          from: currentUser.userId,
          fromSocketId: socket.id,
          reason: "tracks-off",
        });
        Array.from(roomPeerConnections.entries()).forEach(([uid, entry]) => {
          const hasLiveRemote = Boolean(
            entry.stream && entry.stream.getTracks().some((t) => t.readyState === "live")
          );
          if (!roomActiveCallers.has(uid) && !hasLiveRemote) {
            closeSingleRoomPeer(uid);
          }
        });
      }

      if (currentRoomState) renderRoomParticipantsPopover(currentRoomState);
      updateCallUI();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      showCallStatus(
        isVideo ? "Camera requires HTTPS or localhost." : "Microphone requires HTTPS or localhost.",
        true
      );
      return;
    }

    if (isVideo) isTogglingVideo = true;
    else isTogglingMic = true;
    if (toggleBtn) toggleBtn.disabled = true;

    try {
      const constraints = isVideo
        ? {
            video: appSettings.camDeviceId
              ? { deviceId: { ideal: appSettings.camDeviceId } }
              : true,
            audio: false,
          }
        : {
            video: false,
            audio: {
              ...(appSettings.micDeviceId ? { deviceId: { ideal: appSettings.micDeviceId } } : {}),
              echoCancellation: Boolean(appSettings.echoCancellation),
              noiseSuppression: Boolean(appSettings.noiseSuppression),
            },
          };

      const capturedStream = await navigator.mediaDevices.getUserMedia(constraints);
      if (!activeRoomCode) {
        capturedStream.getTracks().forEach((t) => {
          try { t.stop(); } catch (_) {}
        });
        return;
      }

      const wasLocalActive = hasLocalCallActive();
      if (!localStream) localStream = new MediaStream();

      localStream
        .getTracks()
        .filter((t) => t.kind === kind)
        .forEach((oldTrack) => {
          try { oldTrack.stop(); } catch (_) {}
          try { localStream.removeTrack(oldTrack); } catch (_) {}
        });

      capturedStream
        .getTracks()
        .filter((t) => t.kind === kind)
        .forEach((track) => {
          track.enabled = true;
          localStream.addTrack(track);
        });

      if (isVideo) isVideoOn = true;
      else {
        isMicOn = true;
        emitMicStatus();
      }

      if (localVideo && localVideo.srcObject !== localStream) {
        localVideo.srcObject = localStream;
        localVideo.muted = true;
        localVideo.play?.().catch(() => {});
      }
      if (cinemaLocalVideo && cinemaLocalVideo.srcObject !== localStream) {
        cinemaLocalVideo.srcObject = localStream;
        cinemaLocalVideo.muted = true;
        cinemaLocalVideo.play?.().catch(() => {});
      }

      if (!wasLocalActive) {
        hideRoomCallRingBanner();
        socket.emit("webrtc-call-start", {
          roomCode: activeRoomCode,
          from: currentUser.userId,
          fromSocketId: socket.id,
          callType: isVideo ? "video" : "voice",
        });
      }

      syncAllRoomPeerOffers();

      showCallStatus("");
      if (currentRoomState) renderRoomParticipantsPopover(currentRoomState);
      updateCallUI();
    } catch (err) {
      const errName = err?.name || "";
      const label = isVideo ? "Camera" : "Microphone";
      let message = `Could not access ${label.toLowerCase()}.`;
      if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
        message = `${label} permission denied.`;
      } else if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
        message = `No ${label.toLowerCase()} found.`;
      } else if (errName === "NotReadableError" || errName === "TrackStartError") {
        message = `${label} is already in use.`;
      }
      showCallStatus(message, true);
    } finally {
      if (isVideo) isTogglingVideo = false;
      else isTogglingMic = false;
      if (toggleBtn) toggleBtn.disabled = false;
    }
  }

  function resetCinemaBubblePosition() {
    remoteBubbleController?.resetPosition();
    localBubbleController?.resetPosition();
  }

  function clearRemoteCallState() {
    if (remoteStream) {
      remoteStream.getTracks().forEach((track) => {
        try { track.stop(); } catch (_) {}
      });
      remoteStream = null;
    }
    partnerInCall = false;
    isPartnerMicMuted = true;
    hideCinemaRemoteBubble = false;
    [remoteVideo, cinemaRemoteVideo].forEach((vid) => {
      if (vid) vid.srcObject = null;
    });
    remoteBubbleController?.resetPosition();
  }

  function clearLocalCallState() {
    if (typeof stopHubScreenShareTracksOnly === "function") stopHubScreenShareTracksOnly();
    if (localStream) {
      localStream.getTracks().forEach((track) => {
        try { track.stop(); } catch (_) {}
      });
      localStream = null;
    }
    isVideoOn = false;
    isMicOn = false;
    hideCinemaLocalBubble = false;
    needsCallResync = false;
    [localVideo, cinemaLocalVideo].forEach((vid) => {
      if (vid) vid.srcObject = null;
    });
    localBubbleController?.resetPosition();
  }

  function endCall(emitEnd = true, statusMsg = "", forceEmit = false) {
    hideRoomCallRingBanner();
    if (emitEnd && activeRoomCode && currentUser && (hasLocalCallActive() || forceEmit)) {
      socket.emit("webrtc-call-end", {
        roomCode: activeRoomCode,
        from: currentUser.userId,
        fromSocketId: socket.id,
        reason: "hangup",
      });
    }

    if (currentUser?.userId) {
      roomActiveCallers.delete(currentUser.userId);
    }
    if (hubCallStage) {
      hubCallStage.querySelectorAll("video, audio").forEach((el) => {
        try { el.pause?.(); } catch (_) {}
        el.srcObject = null;
      });
    }

    clearLocalCallState();
    clearRemoteCallState();
    closePeerConnectionOnly();
    partnerSocketId = null;

    updateCallUI();
    if (statusMsg) showCallStatus(statusMsg, false);
  }

  // --- CALL BUTTONS & PARTICIPANT EVENTS ---
  videoCallToggleBtn?.addEventListener("click", () => toggleLocalMedia("video"));

  micToggleBtn?.addEventListener("click", () => toggleLocalMedia("audio"));

  localCallTile?.addEventListener("click", () => {
    navigateTo("/account");
  });

  const openPartnerProfile = (e) => {
    if (!partnerUserId) return;
    e.stopPropagation();
    openOtherUserProfileModal(
      partnerProfileData || {
        userId: partnerUserId,
        fullName: p2Name?.textContent?.trim() || "Partner",
        profilePic: p2Avatar?.getAttribute("src") || "img/yuss.jpg",
      }
    );
  };

  p2Name?.addEventListener("click", openPartnerProfile);
  p2Avatar?.addEventListener("click", openPartnerProfile);

  // --- CINEMA MODE CENTERED FLOATING BUBBLES DRAG & HOVER CUT ---
  function clampBubbleToContainer(bubbleEl, left, top) {
    if (!bubbleEl || !boxTemplate) return;
    const bounds = boxTemplate.getBoundingClientRect();
    const bubbleW = bubbleEl.offsetWidth || 110;
    const bubbleH = bubbleEl.offsetHeight || 110;
    const maxLeft = Math.max(0, bounds.width - bubbleW);
    const maxTop = Math.max(0, bounds.height - bubbleH);
    const clampedLeft = Math.min(maxLeft, Math.max(0, left));
    const clampedTop = Math.min(maxTop, Math.max(0, top));
    bubbleEl.style.position = "fixed";
    bubbleEl.style.left = `${clampedLeft}px`;
    bubbleEl.style.top = `${clampedTop}px`;
    bubbleEl.style.transform = "none";
  }

  function makeDraggableCinemaBubble(bubbleEl, { ignoreSelector = "" } = {}) {
    if (!bubbleEl) return { resetPosition: () => {}, clampToViewport: () => {} };

    let dragState = null;
    let hasCustomPos = false;

    const resetPosition = () => {
      hasCustomPos = false;
      dragState = null;
      bubbleEl.classList.remove("dragging");
      bubbleEl.style.position = "";
      bubbleEl.style.left = "";
      bubbleEl.style.top = "";
      bubbleEl.style.transform = "";
    };

    const clampToViewport = () => {
      if (hasCustomPos && isCinemaActive() && bubbleEl.classList.contains("active")) {
        const left = parseFloat(bubbleEl.style.left || "0");
        const top = parseFloat(bubbleEl.style.top || "0");
        clampBubbleToContainer(bubbleEl, left, top);
      }
    };

    bubbleEl.addEventListener("pointerdown", (e) => {
      if (ignoreSelector && e.target.closest(ignoreSelector)) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (!boxTemplate || !bubbleEl.classList.contains("active")) return;

      const containerRect = boxTemplate.getBoundingClientRect();
      const bubbleRect = bubbleEl.getBoundingClientRect();
      dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        initialLeft: bubbleRect.left - containerRect.left,
        initialTop: bubbleRect.top - containerRect.top,
        dragged: false,
      };

      try {
        bubbleEl.setPointerCapture(e.pointerId);
      } catch (_) {}
    });

    bubbleEl.addEventListener("pointermove", (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (!dragState.dragged && Math.hypot(dx, dy) > 5) {
        dragState.dragged = true;
        hasCustomPos = true;
        bubbleEl.classList.add("dragging");
      }
      if (dragState.dragged) {
        clampBubbleToContainer(bubbleEl, dragState.initialLeft + dx, dragState.initialTop + dy);
      }
    });

    const finishDrag = (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      try {
        if (bubbleEl.hasPointerCapture(e.pointerId)) {
          bubbleEl.releasePointerCapture(e.pointerId);
        }
      } catch (_) {}
      bubbleEl.classList.remove("dragging");
      dragState = null;
    };

    bubbleEl.addEventListener("pointerup", finishDrag);
    bubbleEl.addEventListener("pointercancel", finishDrag);

    return { resetPosition, clampToViewport };
  }

  cinemaCutCallBtn?.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
  });

  cinemaCutCallBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    hideCinemaRemoteBubble = true;
    updateCallUI();
  });

  cinemaLocalHideBtn?.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
  });

  cinemaLocalHideBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    hideCinemaLocalBubble = true;
    updateCallUI();
  });

  const restoreHiddenVideoBubbles = (e) => {
    e?.stopPropagation?.();
    hideCinemaRemoteBubble = false;
    hideCinemaLocalBubble = false;
    updateCallUI();
  };

  restoreBubblesPill?.addEventListener("click", restoreHiddenVideoBubbles);
  showVideoBubblesBtn?.addEventListener("click", restoreHiddenVideoBubbles);

  remoteBubbleController = makeDraggableCinemaBubble(cinemaCallBubble, {
    ignoreSelector: ".cinema-cut-call-btn",
  });

  localBubbleController = makeDraggableCinemaBubble(cinemaLocalBubble, {
    ignoreSelector: ".cinema-cut-call-btn",
  });

  window.addEventListener("resize", () => {
    remoteBubbleController?.clampToViewport();
    localBubbleController?.clampToViewport();
  });

  socket.on("participant-mic-status", ({ userId, isMicMuted } = {}) => {
    if (!activeRoomCode) return;
    if (userId && currentUser?.userId && userId === currentUser.userId) return;
    if (userId) {
      roomParticipantMicState.set(userId, Boolean(isMicMuted));
      if (userId === partnerUserId) {
        isPartnerMicMuted = Boolean(isMicMuted);
      }
    }
    if (currentRoomState) renderRoomParticipantsPopover(currentRoomState);
    updateCallUI();
  });

  // --- SOCKET.IO WEBRTC SIGNALING LISTENERS (TARGETED MULTI-USER) ---
  socket.on("webrtc-call-start", ({ from, fromSocketId, user } = {}) => {
    if (!activeRoomCode) return;
    if (!from || from === currentUser?.userId) return;
    const wasEmpty = roomActiveCallers.size === 0;
    const alreadyKnown = roomActiveCallers.has(from);
    roomActiveCallers.set(from, {
      userId: from,
      socketId: fromSocketId || roomActiveCallers.get(from)?.socketId || "",
      user: user || null,
    });
    if (!alreadyKnown && wasEmpty) {
      playIncomingRingChimeOnce();
    }
    if (from === partnerUserId) {
      if (fromSocketId) partnerSocketId = fromSocketId;
      partnerInCall = true;
    }
    showCallStatus("");
    if (currentRoomState) updateParticipantsBar(currentRoomState);
    else updateCallUI();
    if (hasLocalCallActive() && localStream) {
      const entry = ensureRoomPeerEntry(from, fromSocketId);
      if (entry) addLocalTracksToPeerEntry(entry);
    }
  });

  socket.on("webrtc-offer", ({ offer, from, fromSocketId } = {}) => {
    if (!activeRoomCode || !offer || !from || from === currentUser?.userId) return;
    const offerHasActiveMedia = /\r?\na=(sendrecv|sendonly)/m.test(offer.sdp || "");
    if (offerHasActiveMedia) {
      roomActiveCallers.set(from, {
        userId: from,
        socketId: fromSocketId || roomActiveCallers.get(from)?.socketId || "",
        user: roomActiveCallers.get(from)?.user || null,
      });
      if (from === partnerUserId) {
        partnerInCall = true;
      }
    }

    const entry = ensureRoomPeerEntry(from, fromSocketId);
    if (!entry) return;
    const pc = entry.pc;
    enqueueRtcSignal(entry, async () => {
      const polite = isPolitePeer(from, fromSocketId);
      const offerCollision = entry.makingOffer || pc.signalingState !== "stable";

      entry.ignoreOffer = !polite && offerCollision;
      if (entry.ignoreOffer) return;

      try {
        entry.ignoreOffer = false;
        if (offerCollision && pc.signalingState === "have-local-offer") {
          await pc.setLocalDescription({ type: "rollback" });
        }
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        await flushPendingIceCandidates(entry);

        if (hasLocalCallActive() && localStream) {
          addLocalTracksToPeerEntry(entry);
        }

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit("webrtc-answer", {
          roomCode: activeRoomCode,
          answer: pc.localDescription,
          from: currentUser?.userId || "",
          fromSocketId: socket.id,
          toUserId: entry.remoteUserId,
          toSocketId: entry.remoteSocketId || fromSocketId || undefined,
        });
        if (currentRoomState) renderRoomParticipantsPopover(currentRoomState);
        updateCallUI();
        runPendingNegotiation(entry);
      } catch (err) {
        console.error("Error handling webrtc-offer:", err);
      }
    });
  });

  socket.on("webrtc-answer", ({ answer, from, fromSocketId } = {}) => {
    if (!activeRoomCode || !answer || !from) return;
    const entry = roomPeerConnections.get(from);
    if (!entry?.pc) return;
    if (fromSocketId) entry.remoteSocketId = fromSocketId;
    const pc = entry.pc;
    enqueueRtcSignal(entry, async () => {
      if (pc.signalingState !== "have-local-offer") return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(answer));
        entry.ignoreOffer = false;
        await flushPendingIceCandidates(entry);
        updateCallUI();
        runPendingNegotiation(entry);
      } catch (err) {
        console.error("Error handling webrtc-answer:", err);
      }
    });
  });

  socket.on("webrtc-ice-candidate", ({ candidate, from, fromSocketId } = {}) => {
    if (!activeRoomCode || !candidate || !from || from === currentUser?.userId) return;
    const entry = ensureRoomPeerEntry(from, fromSocketId);
    if (!entry?.pc) return;
    const pc = entry.pc;
    enqueueRtcSignal(entry, async () => {
      try {
        if (pc.remoteDescription && pc.remoteDescription.type) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } else {
          entry.pendingIceCandidates.push(candidate);
        }
      } catch (err) {
        if (!entry.ignoreOffer) console.error("Error adding ICE candidate:", err);
      }
    });
  });

  socket.on("webrtc-call-end", ({ from, reason } = {}) => {
    if (!activeRoomCode) return;
    if (from && from !== currentUser?.userId) {
      roomActiveCallers.delete(from);
      if (reason === "left") {
        roomParticipantMicState.delete(from);
        closeSingleRoomPeer(from);
      } else {
        const entry = roomPeerConnections.get(from);
        if (entry) {
          if (entry.stream) {
            entry.stream.getTracks().forEach((t) => {
              try { t.stop(); } catch (_) {}
            });
            entry.stream = null;
          }
          if (entry.audioEl) {
            entry.audioEl.srcObject = null;
            entry.audioEl.muted = true;
          }
          if (!hasLocalCallActive()) {
            closeSingleRoomPeer(from);
          }
        }
      }
      if (currentRoomState) updateParticipantsBar(currentRoomState);
      else {
        syncAllRoomPeerMedia();
        updateCallUI();
      }
      return;
    }
    if (!partnerInCall && !remoteStream && roomPeerConnections.size === 0) return;
    clearRemoteCallState();
    if (!hasLocalCallActive()) {
      closePeerConnectionOnly();
    }
    updateCallUI();
  });

  socket.on("partner-spotify-status", ({ userId, track } = {}) => {
    if (!activeRoomCode) return;
    if (userId && currentUser?.userId && userId === currentUser.userId) return;
    if (userId) partnerUserId = userId;
    partnerSpotifyTrack = track && track.isPlaying ? track : null;
    renderSpotifyPresenceIndicators();
  });

  socket.on("room-call-ring", (payload = {}) => {
    showRoomCallRingBanner(payload);
  });

  socket.on("room-call-ring-cancel", ({ roomId, callerId } = {}) => {
    if (roomId && activeRoomCode && roomId !== activeRoomCode) return;
    if (!callerId || !activeRoomCallRing?.callerId || activeRoomCallRing.callerId === callerId) {
      hideRoomCallRingBanner();
    }
  });

  socket.on("room-call-ended", ({ roomId } = {}) => {
    if (roomId && activeRoomCode && roomId !== activeRoomCode) return;
    hideRoomCallRingBanner();
  });

  socket.on("room-closed", ({ roomCode } = {}) => {
    if (!activeRoomCode || (roomCode && roomCode !== activeRoomCode)) return;
    hideRoomCallRingBanner();
    partnerSpotifyTrack = null;
    renderSpotifyPresenceIndicators();
    resetRoomView(false, true);
    if (normalizeRoutePath(window.location.pathname).startsWith("/room/")) {
      window.history.replaceState({}, "", "/");
    }
  });

  // =========================================================================
  // 7. SOCIAL DIRECT MESSAGING (/social & /social/:friendId)
  // =========================================================================
  const dmBackHomeBtn = document.getElementById("dm-back-home-btn");
  const dmSearchInput = document.getElementById("dm-search-input");
  const dmConversationList = document.getElementById("dm-conversation-list");
  const dmChatPane = document.getElementById("dm-chat-pane");
  const dmEmptyState = document.getElementById("dm-empty-state");
  const dmChatActive = document.getElementById("dm-chat-active");
  const dmHeaderProfileBtn = document.getElementById("dm-header-profile-btn");
  const dmChatBackBtn = document.getElementById("dm-chat-back-btn");
  const dmHeaderAvatarWrap = document.getElementById("dm-header-avatar-wrap");
  const dmHeaderName = document.getElementById("dm-header-name");
  const dmHeaderStatus = document.getElementById("dm-header-status");
  const dmHeaderStatusLabel = document.getElementById("dm-header-status-label");
  const dmVoiceCallBtn = document.getElementById("dm-voice-call-btn");
  const dmChatSearchBtn = document.getElementById("dm-chat-search-btn");
  const dmHeaderMoreBtn = document.getElementById("dm-header-more-btn");
  const dmHeaderMoreMenu = document.getElementById("dm-header-more-menu");
  const dmMenuVideoBtn = document.getElementById("dm-menu-video-btn");
  const dmMenuInviteBtn = document.getElementById("dm-menu-invite-btn");
  const dmMenuWallpaperBtn = document.getElementById("dm-menu-wallpaper-btn");
  const dmMenuBlockBtn = document.getElementById("dm-menu-block-btn");
  const dmMenuDeleteChatBtn = document.getElementById("dm-menu-delete-chat-btn");
  const dmMenuExitBtn = document.getElementById("dm-menu-exit-btn");
  const dmForwardModal = document.getElementById("dm-forward-modal");
  const dmForwardCloseBtn = document.getElementById("dm-forward-close-btn");
  const dmForwardSearchInput = document.getElementById("dm-forward-search-input");
  const dmForwardList = document.getElementById("dm-forward-list");
  const dmWallpaperModal = document.getElementById("dm-wallpaper-modal");
  const dmWallpaperCloseBtn = document.getElementById("dm-wallpaper-close-btn");
  const dmWallpaperPresets = document.getElementById("dm-wallpaper-presets");
  const dmWallpaperUrlForm = document.getElementById("dm-wallpaper-url-form");
  const dmWallpaperUrlInput = document.getElementById("dm-wallpaper-url-input");
  const dmWallpaperUploadBtn = document.getElementById("dm-wallpaper-upload-btn");
  const dmWallpaperFileInput = document.getElementById("dm-wallpaper-file-input");
  const dmWallpaperResetBtn = document.getElementById("dm-wallpaper-reset-btn");
  const dmActionConfirmModal = document.getElementById("dm-action-confirm-modal");
  const dmActionConfirmTitle = document.getElementById("dm-action-confirm-title");
  const dmActionConfirmBody = document.getElementById("dm-action-confirm-body");
  const dmActionConfirmCancel = document.getElementById("dm-action-confirm-cancel");
  const dmActionConfirmSubmit = document.getElementById("dm-action-confirm-submit");
  const socialCallPane = document.getElementById("social-call-pane");
  const dmCallPaneTitle = document.getElementById("dm-call-pane-title");
  const dmCallBannerText = document.getElementById("dm-call-banner-text");
  const dmCallTimerEl = document.getElementById("dm-call-timer");
  const dmCallMutedBadge = document.getElementById("dm-call-muted-badge");
  const dmCallVoiceStage = document.getElementById("dm-call-voice-stage");
  const dmCallAvatarWrap = document.getElementById("dm-call-avatar-wrap");
  const dmCallVoiceName = document.getElementById("dm-call-voice-name");
  const dmCallVoiceStatus = document.getElementById("dm-call-voice-status");
  const dmVideoStage = document.getElementById("dm-video-stage");
  const dmCallMuteBtn = document.getElementById("dm-call-mute-btn");
  const dmCallMuteIcon = document.getElementById("dm-call-mute-icon");
  const dmCallCamBtn = document.getElementById("dm-call-cam-btn");
  const dmCallCamIcon = document.getElementById("dm-call-cam-icon");
  const dmCallScreenBtn = document.getElementById("dm-call-screen-btn");
  const dmCallHangupBtn = document.getElementById("dm-call-hangup-btn");
  const dmRemoteVideo = document.getElementById("dm-remote-video");
  const dmLocalVideo = document.getElementById("dm-local-video");
  const dmInchatSearchBar = document.getElementById("dm-inchat-search-bar");
  const dmInchatSearchInput = document.getElementById("dm-inchat-search-input");
  const dmInchatSearchCount = document.getElementById("dm-inchat-search-count");
  const dmInchatPrevBtn = document.getElementById("dm-inchat-prev-btn");
  const dmInchatNextBtn = document.getElementById("dm-inchat-next-btn");
  const dmInchatCloseBtn = document.getElementById("dm-inchat-close-btn");
  const dmMessagesContainer = document.getElementById("dm-messages-container");
  const dmReplyPreviewBar = document.getElementById("dm-reply-preview-bar");
  const dmReplyPreviewAuthor = document.getElementById("dm-reply-preview-author");
  const dmReplyPreviewSnippet = document.getElementById("dm-reply-preview-snippet");
  const dmCancelReplyBtn = document.getElementById("dm-cancel-reply-btn");
  const dmAttachPopover = document.getElementById("dm-attach-popover");
  const dmUploadImageBtn = document.getElementById("dm-upload-image-btn");
  const dmImageInput = document.getElementById("dm-image-input");
  const dmGifSearchInput = document.getElementById("dm-gif-search-input");
  const dmGifGrid = document.getElementById("dm-gif-grid");
  const dmEmojiPopover = document.getElementById("dm-emoji-popover");
  const dmEmojiSearch = document.getElementById("dm-emoji-search");
  const dmEmojiTabs = document.getElementById("dm-emoji-tabs");
  const dmEmojiScroll = document.getElementById("dm-emoji-scroll");
  const dmEmojiGrid = document.getElementById("dm-emoji-grid");
  const dmEmojiEmpty = document.getElementById("dm-emoji-empty");
  const dmComposerArea = document.getElementById("dm-composer-area");
  const dmComposerForm = document.getElementById("dm-composer-form");
  const dmAttachBtn = document.getElementById("dm-attach-btn");
  const dmMessageInput = document.getElementById("dm-message-input");
  const dmEmojiBtn = document.getElementById("dm-emoji-btn");
  const dmSendBtn = document.getElementById("dm-send-btn");
  const dmIncomingCallBanner = document.getElementById("dm-incoming-call-banner");
  const dmIncomingCallAvatar = document.getElementById("dm-incoming-call-avatar");
  const dmIncomingCallName = document.getElementById("dm-incoming-call-name");
  const dmIncomingCallSub = document.getElementById("dm-incoming-call-sub");
  const dmIncomingAcceptBtn = document.getElementById("dm-incoming-accept-btn");
  const dmIncomingDeclineBtn = document.getElementById("dm-incoming-decline-btn");
  const dmRemoteAudio = document.getElementById("dm-remote-audio");

  // User Info Card selectors (strictly inside #section-social)
  const socialUserInfoModal = document.getElementById("social-user-info-modal");
  const suiCloseBtn = document.getElementById("sui-close-btn");
  const suiAccountBtn = document.getElementById("sui-account-btn");
  const suiEditBtn = document.getElementById("sui-edit-btn");
  const suiAvatarWrap = document.getElementById("sui-avatar-wrap");
  const suiDisplayName = document.getElementById("sui-display-name");
  const suiNicknameForm = document.getElementById("sui-nickname-form");
  const suiNicknameInput = document.getElementById("sui-nickname-input");
  const suiNicknameReset = document.getElementById("sui-nickname-reset");
  const suiCallBtn = document.getElementById("sui-call-btn");
  const suiMuteBtn = document.getElementById("sui-mute-btn");
  const suiMuteIcon = document.getElementById("sui-mute-icon");
  const suiMuteLabel = document.getElementById("sui-mute-label");
  const suiMoreBtn = document.getElementById("sui-more-btn");
  const suiMoreMenu = document.getElementById("sui-more-menu");
  const suiMoreVideoBtn = document.getElementById("sui-more-video-btn");
  const suiMoreInviteBtn = document.getElementById("sui-more-invite-btn");
  const suiMoreShareBtn = document.getElementById("sui-more-share-btn");
  const suiMoreBlockBtn = document.getElementById("sui-more-block-btn");
  const suiBlockConfirm = document.getElementById("sui-block-confirm");
  const suiBlockCancelBtn = document.getElementById("sui-block-cancel-btn");
  const suiBlockSubmitBtn = document.getElementById("sui-block-submit-btn");
  const suiContactCard = document.getElementById("sui-contact-card");
  const suiContactValue = document.getElementById("sui-contact-value");
  const suiContactLabel = document.getElementById("sui-contact-label");
  const suiTabMedia = document.getElementById("sui-tab-media");
  const suiTabLinks = document.getElementById("sui-tab-links");
  const suiMediaPanel = document.getElementById("sui-media-panel");
  const suiMediaGrid = document.getElementById("sui-media-grid");
  const suiMediaEmpty = document.getElementById("sui-media-empty");
  const suiLinksPanel = document.getElementById("sui-links-panel");
  const suiLinksList = document.getElementById("sui-links-list");
  const suiLinksEmpty = document.getElementById("sui-links-empty");
  const suiMediaLightbox = document.getElementById("sui-media-lightbox");
  const suiLightboxClose = document.getElementById("sui-lightbox-close");
  const suiLightboxImg = document.getElementById("sui-lightbox-img");

  const socialFriendProfileModal = document.getElementById("social-friend-profile-modal");
  const sfpCloseBtn = document.getElementById("sfp-close-btn");
  const sfpAvatarImg = document.getElementById("sfp-avatar-img");
  const sfpAvatarFallback = document.getElementById("sfp-avatar-fallback");
  const sfpStatusDot = document.getElementById("sfp-status-dot");
  const sfpThoughtText = document.getElementById("sfp-thought-text");
  const sfpDisplayName = document.getElementById("sfp-display-name");
  const sfpActivitySection = document.getElementById("sfp-activity-section");
  const sfpActivityCard = document.getElementById("sfp-activity-card");
  const sfpUsername = document.getElementById("sfp-username");
  const sfpPronouns = document.getElementById("sfp-pronouns");
  const sfpCountry = document.getElementById("sfp-country");
  const sfpGenres = document.getElementById("sfp-genres");
  const sfpBio = document.getElementById("sfp-bio");
  const sfpMemberSince = document.getElementById("sfp-member-since");
  const sfpSocialLinks = document.getElementById("sfp-social-links");
  const sfpSpotifyRow = document.getElementById("sfp-spotify-row");
  const sfpSpotifyLabel = document.getElementById("sfp-spotify-label");
  const sfpConnectionsEmpty = document.getElementById("sfp-connections-empty");

  const DM_MUTED_STORAGE_KEY = "jamming_dm_muted_friends";
  const DM_NICKNAMES_STORAGE_KEY = "jamming_dm_nicknames";
  const DM_WALLPAPERS_STORAGE_KEY = "jamming_dm_wallpapers";
  const DM_QUICK_REACTIONS = ["❤️", "😂", "👍"];
  const DM_WALLPAPER_PRESET_CSS = {
    default: "",
    "midnight-navy":
      "linear-gradient(165deg, rgba(16, 22, 47, 0.34) 0%, rgba(10, 14, 30, 0.24) 100%)",
    "deep-violet":
      "radial-gradient(circle at 80% 25%, rgba(124, 108, 240, 0.42), transparent 60%), linear-gradient(160deg, rgba(22, 19, 58, 0.92), rgba(14, 16, 38, 0.92))",
    "charcoal-aurora":
      "radial-gradient(circle at 25% 25%, rgba(20, 184, 166, 0.36), transparent 60%), linear-gradient(160deg, rgba(17, 25, 43, 0.9), rgba(9, 13, 22, 0.92))",
    "minimal-dark":
      "linear-gradient(160deg, rgba(17, 19, 26, 0.92), rgba(7, 8, 12, 0.94))",
    aurora:
      "radial-gradient(circle at 20% 20%, rgba(20, 184, 166, 0.36), transparent 60%), linear-gradient(160deg, rgba(13, 22, 51, 0.9), rgba(7, 27, 46, 0.92))",
    violet:
      "radial-gradient(circle at 80% 25%, rgba(124, 108, 240, 0.42), transparent 60%), linear-gradient(160deg, rgba(22, 19, 58, 0.92), rgba(14, 16, 38, 0.92))",
    nebula:
      "radial-gradient(circle at 30% 70%, rgba(59, 130, 246, 0.38), transparent 60%), linear-gradient(160deg, rgba(11, 20, 55, 0.92), rgba(26, 16, 59, 0.92))",
    velvet:
      "radial-gradient(circle at 75% 20%, rgba(236, 72, 153, 0.36), transparent 60%), linear-gradient(160deg, rgba(29, 17, 45, 0.92), rgba(15, 20, 42, 0.92))",
  };

  let dmSavedConversation = null;
  let dmConversations = [];
  let dmActiveFriend = null;
  let dmMessages = [];
  const renderedDmIds = new Set();
  let dmLastRenderedDateKey = "";
  let dmReplyingTo = null;
  let dmEditingMessage = null;
  let dmForwardingMessage = null;
  let dmPendingConfirmAction = null;
  let dmTypingUserId = null;
  let dmTypingClearTimer = null;
  let dmLocalTypingTimer = null;
  let dmGifLoadSeq = 0;
  let dmGifSearchTimer = null;
  let dmSearchMatches = [];
  let dmSearchMatchIndex = -1;
  let dmLoadSeq = 0;
  const DM_PAGE_SIZE = 50;
  const dmMessagesCache = new Map();
  let dmMainFetchController = null;
  let dmRoomFetchController = null;

  function getDmCacheKey(rawId) {
    const clean = String(rawId || "").trim();
    if (!clean) return "";
    return currentUser?.userId && clean === currentUser.userId ? "saved" : clean;
  }

  function mergeDmMessagesChronological(existingList = [], incomingList = []) {
    const byId = new Map();
    for (const m of existingList) {
      if (m && m._id) byId.set(String(m._id), m);
    }
    for (const m of incomingList) {
      if (m && m._id) byId.set(String(m._id), m);
    }
    return Array.from(byId.values()).sort((a, b) => {
      const ta = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tb = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
      return ta - tb;
    });
  }

  function areDmMessageListsEqual(a = [], b = []) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const ma = a[i];
      const mb = b[i];
      if (!ma || !mb || ma._id !== mb._id || ma.text !== mb.text || ma.read !== mb.read || ma.editedAt !== mb.editedAt) {
        return false;
      }
      const ra = Array.isArray(ma.reactions) ? ma.reactions.length : 0;
      const rb = Array.isArray(mb.reactions) ? mb.reactions.length : 0;
      if (ra !== rb) return false;
    }
    return true;
  }
  let dmGlobalUserResults = [];
  let dmUserSearchTimer = null;
  let dmUserSearchSeq = 0;
  let dmLastUserSearchQuery = "";
  let suiActiveTab = "media";
  let suiContactCopyValue = "";

  let dmCallPc = null;
  let dmVideoSender = null;
  let dmLocalAudioStream = null;
  let dmScreenStream = null;
  let dmCallPeerId = null;
  let dmCallPeerName = "";
  let dmCallPeerConv = null;
  let dmCallStatusText = "";
  let dmCallMuted = false;
  let dmCallWithVideo = false;
  let dmCallCamEnabled = false;
  let dmCallRemoteHasVideo = false;
  let dmCallTimerInterval = null;
  let dmCallStartedAt = 0;
  let dmPendingIce = [];
  let dmIncomingOffer = null;

  const DM_MIC_ON_SVG =
    '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line>';
  const DM_MIC_OFF_SVG =
    '<line x1="1" y1="1" x2="23" y2="23"></line><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"></path><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line>';
  const DM_CAM_ON_SVG =
    '<polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect>';
  const DM_CAM_OFF_SVG =
    '<path d="M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.66 0H14a2 2 0 0 1 2 2v3.34l1 1L23 7v10"></path><line x1="1" y1="1" x2="23" y2="23"></line>';

  function loadStoredJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveStoredJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  const dmMutedFriends = new Set(
    (() => {
      const list = loadStoredJson(DM_MUTED_STORAGE_KEY, []);
      return Array.isArray(list) ? list.filter((id) => typeof id === "string" && id.trim()) : [];
    })()
  );
  const dmFriendNicknames = (() => {
    const map = loadStoredJson(DM_NICKNAMES_STORAGE_KEY, {});
    return map && typeof map === "object" && !Array.isArray(map) ? map : {};
  })();

  function isDmFriendMuted(friendId) {
    return Boolean(friendId && dmMutedFriends.has(String(friendId)));
  }

  function getDmDisplayName(conv) {
    if (!conv) return "Friend";
    if (conv.isSavedMessages) {
      if (conv.fullName && conv.fullName.toLowerCase() !== "saved messages") {
        return conv.fullName;
      }
      return "Saved messages";
    }
    const fid = conv.friendId || conv.userId;
    const custom = fid && typeof dmFriendNicknames[fid] === "string" ? dmFriendNicknames[fid].trim() : "";
    return custom || conv.fullName || "Jammer";
  }

  function getDmRouteSlug(conv) {
    if (!conv) return "";
    if (conv.isSavedMessages || conv.friendId === "saved") return "saved";
    const cleanUsername =
      typeof conv.username === "string" ? conv.username.trim().replace(/^@+/, "") : "";
    return cleanUsername || conv.friendId || conv.userId || "";
  }

  function getDmRoutePath(conv) {
    const slug = getDmRouteSlug(conv);
    return slug ? `/social/${encodeURIComponent(slug)}` : "/social";
  }

  function resolveDmConversationTarget(rawParam) {
    const cleaned = String(rawParam || "").trim().replace(/^@+/, "");
    if (!cleaned) return null;
    if (
      cleaned.toLowerCase() === "saved" ||
      (currentUser?.userId && cleaned === currentUser.userId)
    ) {
      return dmSavedConversation || { friendId: "saved", isSavedMessages: true };
    }
    const lower = cleaned.toLowerCase();
    return (
      dmConversations.find((c) => c.friendId === cleaned || c.userId === cleaned) ||
      dmConversations.find(
        (c) =>
          typeof c.username === "string" &&
          c.username.trim().replace(/^@+/, "").toLowerCase() === lower
      ) ||
      null
    );
  }

  const DM_AVATAR_GRADIENTS = [
    "linear-gradient(135deg, #7c6cf0, #4f46e5)",
    "linear-gradient(135deg, #ec4899, #be185d)",
    "linear-gradient(135deg, #14b8a6, #0f766e)",
    "linear-gradient(135deg, #f59e0b, #d97706)",
    "linear-gradient(135deg, #3b82f6, #1d4ed8)",
    "linear-gradient(135deg, #8b5cf6, #6d28d9)",
  ];
  const RECENT_EMOJIS_KEY = "jamming_recent_emojis";
  const APPLE_EMOJI_CDN = "https://cdn.jsdelivr.net/npm/emoji-datasource-apple/img/apple/64/";
  const DEFAULT_RECENT_EMOJIS = [
    "😂", "❤️", "🔥", "😍", "😭", "👍", "✨", "🥰",
    "😎", "🎉", "👏", "🙌", "🥺", "💀", "💯", "🍿",
  ];

  const DM_EMOJI_CATEGORIES = [
    {
      id: "recent",
      label: "Frequently Used",
      icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
      items: [],
    },
    {
      id: "smileys",
      label: "Smileys & People",
      icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><circle cx="9" cy="9.5" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="9.5" r="1" fill="currentColor" stroke="none"/></svg>',
      items: [
        ["😀", "grinning face smile happy"], ["😃", "grinning big eyes happy"], ["😄", "smile happy joy"], ["😁", "beaming grin"],
        ["😆", "laughing squint xd"], ["😅", "sweat smile relief nervous"], ["🤣", "rofl rolling laughing"], ["😂", "joy tears laughing lol"],
        ["🙂", "slightly smiling"], ["🙃", "upside down silly"], ["😉", "wink flirt"], ["😊", "blush smiling warm"],
        ["😇", "halo angel innocent"], ["🥰", "smiling hearts love adore"], ["😍", "heart eyes love crush"], ["🤩", "star struck excited wow"],
        ["😘", "kiss blow heart"], ["😗", "kissing face"], ["😚", "kissing closed eyes"], ["😋", "yum delicious tongue"],
        ["😛", "tongue out playful"], ["😜", "wink tongue crazy"], ["🤪", "zany goofy wild"], ["😝", "squinting tongue"],
        ["🤑", "money mouth rich"], ["🤗", "hugging face hug"], ["🤭", "hand over mouth giggle oops"], ["🤫", "shushing quiet secret"],
        ["🤔", "thinking hmm"], ["🤐", "zipper mouth secret"], ["🤨", "raised eyebrow skeptical"], ["😐", "neutral meh"],
        ["😑", "expressionless blank"], ["😶", "no mouth silent"], ["😏", "smirk sly"], ["😒", "unamused side eye"],
        ["🙄", "eye roll whatever"], ["😬", "grimacing awkward cringe"], ["😮‍💨", "exhale sigh relief"], ["😌", "relieved peaceful"],
        ["😔", "pensive sad"], ["😪", "sleepy tired"], ["🤤", "drooling hungry"], ["😴", "sleeping zzz"],
        ["😷", "medical mask sick"], ["🤒", "thermometer fever sick"], ["🤕", "bandage hurt"], ["🤢", "nauseated sick gross"],
        ["🤮", "vomiting barf"], ["🤧", "sneezing cold"], ["🥵", "hot sweating"], ["🥶", "cold freezing"],
        ["🥴", "woozy dizzy drunk"], ["😵", "dizzy knocked out"], ["🤯", "exploding head mind blown"], ["🤠", "cowboy hat"],
        ["🥳", "partying celebrate birthday"], ["🥸", "disguised glasses"], ["😎", "sunglasses cool"], ["🤓", "nerd glasses geek"],
        ["🧐", "monocle inspect"], ["😕", "confused unsure"], ["😟", "worried anxious"], ["🙁", "frowning slightly sad"],
        ["😮", "open mouth surprise"], ["😯", "hushed wow"], ["😲", "astonished shocked"], ["😳", "flushed embarrassed"],
        ["🥺", "pleading puppy eyes please"], ["😦", "frowning open mouth"], ["😨", "fearful scared"], ["😰", "anxious sweat"],
        ["😥", "sad relieved"], ["😢", "crying tear sad"], ["😭", "loudly crying sobbing"], ["😱", "screaming shocked"],
        ["😖", "confounded frustrated"], ["😣", "persevering struggle"], ["😞", "disappointed sad"], ["😓", "downcast sweat"],
        ["😩", "weary tired"], ["😫", "tired exhausted"], ["🥱", "yawning bored"], ["😤", "steam nose triumph mad"],
        ["😡", "pouting angry red"], ["😠", "angry mad"], ["🤬", "cursing swearing symbols"], ["😈", "smiling horns devil"],
        ["👿", "angry devil"], ["💀", "skull dead lmao"], ["☠️", "skull crossbones"], ["💩", "poop"],
        ["🤡", "clown"], ["👻", "ghost boo"], ["👽", "alien ufo"], ["🤖", "robot"],
        ["👋", "wave hello bye"], ["🤚", "raised back hand"], ["🖐️", "hand splayed"], ["✋", "raised hand stop"],
        ["👌", "ok hand perfect"], ["🤌", "pinched fingers italian"], ["✌️", "victory peace"], ["🤞", "crossed fingers luck"],
        ["🤟", "love you gesture"], ["🤘", "rock on horns"], ["🤙", "call me shaka"], ["👈", "point left"],
        ["👉", "point right"], ["👆", "point up"], ["👇", "point down"], ["☝️", "index up"],
        ["👍", "thumbs up like yes ok"], ["👎", "thumbs down dislike no"], ["✊", "raised fist"], ["👊", "fist bump punch"],
        ["👏", "clap applause bravo"], ["🙌", "raising hands praise yay"], ["🫶", "heart hands love"], ["👐", "open hands"],
        ["🤝", "handshake deal agree"], ["🙏", "pray please thanks namaste"], ["✍️", "writing hand"], ["💅", "nail polish slay"],
        ["💪", "muscle strong flex"], ["👀", "eyes look"], ["🧠", "brain smart"], ["💋", "kiss mark lips"],
        ["👶", "baby"], ["🧒", "child"], ["👦", "boy"], ["👧", "girl"],
        ["🧑", "person"], ["👨", "man"], ["👩", "woman"], ["🧑‍💻", "coder developer"],
        ["🕺", "dancing man"], ["💃", "dancing woman"], ["👯", "party dancers"], ["🫂", "people hugging"],
        ["👑", "crown king queen"], ["💍", "ring wedding"],
      ],
    },
    {
      id: "animals",
      label: "Animals & Nature",
      icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>',
      items: [
        ["🐶", "dog puppy pet"], ["🐱", "cat kitten meow"], ["🐭", "mouse"], ["🐹", "hamster"],
        ["🐰", "rabbit bunny"], ["🦊", "fox"], ["🐻", "bear"], ["🐼", "panda"],
        ["🐻‍❄️", "polar bear"], ["🐨", "koala"], ["🐯", "tiger"], ["🦁", "lion"],
        ["🐮", "cow"], ["🐷", "pig"], ["🐸", "frog"], ["🐵", "monkey"],
        ["🙈", "see no evil monkey"], ["🙉", "hear no evil monkey"], ["🙊", "speak no evil monkey"], ["🐔", "chicken"],
        ["🐧", "penguin"], ["🐦", "bird"], ["🐤", "chick"], ["🦅", "eagle"],
        ["🦉", "owl"], ["🦇", "bat"], ["🐺", "wolf"], ["🐴", "horse"],
        ["🦄", "unicorn magic"], ["🐝", "bee honey"], ["🦋", "butterfly"], ["🐌", "snail"],
        ["🐞", "ladybug"], ["🐜", "ant"], ["🕷️", "spider"], ["🐢", "turtle"],
        ["🐍", "snake"], ["🦖", "t-rex dinosaur"], ["🦕", "dinosaur"], ["🐙", "octopus"],
        ["🦑", "squid"], ["🦞", "lobster"], ["🦀", "crab"], ["🐠", "tropical fish"],
        ["🐟", "fish"], ["🐬", "dolphin"], ["🐳", "whale"], ["🦈", "shark"],
        ["🐊", "crocodile"], ["🦓", "zebra"], ["🦍", "gorilla"], ["🐘", "elephant"],
        ["🦒", "giraffe"], ["🦘", "kangaroo"], ["🦌", "deer"], ["🦚", "peacock"],
        ["🦩", "flamingo"], ["🐾", "paw prints"], ["🌵", "cactus"], ["🎄", "christmas tree"],
        ["🌲", "evergreen tree"], ["🌳", "tree"], ["🌴", "palm tree"], ["🌱", "seedling sprout"],
        ["🌿", "herb leaf"], ["☘️", "shamrock"], ["🍀", "four leaf clover luck"], ["🍁", "maple leaf"],
        ["🍂", "fallen leaf autumn"], ["🍄", "mushroom"], ["💐", "bouquet flowers"], ["🌷", "tulip"],
        ["🌹", "rose flower"], ["🌺", "hibiscus"], ["🌸", "cherry blossom sakura"], ["🌼", "blossom"],
        ["🌻", "sunflower"], ["🌞", "sun face"], ["🌝", "full moon face"], ["🌙", "crescent moon"],
        ["⭐", "star"], ["🌟", "glowing star"], ["⚡", "lightning bolt zap"], ["🔥", "fire flame lit hot"],
        ["🌈", "rainbow"], ["☁️", "cloud"], ["🌧️", "rain cloud"], ["❄️", "snowflake snow cold"],
        ["💧", "droplet water"], ["🌊", "wave ocean water"],
      ],
    },
    {
      id: "food",
      label: "Food & Drink",
      icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"/><line x1="6" y1="2" x2="6" y2="4"/><line x1="10" y1="2" x2="10" y2="4"/><line x1="14" y1="2" x2="14" y2="4"/></svg>',
      items: [
        ["🍎", "red apple fruit"], ["🍐", "pear"], ["🍊", "tangerine orange"], ["🍋", "lemon"],
        ["🍌", "banana"], ["🍉", "watermelon"], ["🍇", "grapes"], ["🍓", "strawberry"],
        ["🫐", "blueberries"], ["🍈", "melon"], ["🍒", "cherries"], ["🍑", "peach"],
        ["🥭", "mango"], ["🍍", "pineapple"], ["🥥", "coconut"], ["🥝", "kiwi"],
        ["🍅", "tomato"], ["🥑", "avocado"], ["🥦", "broccoli"], ["🥬", "leafy green"],
        ["🥒", "cucumber"], ["🌶️", "hot pepper spicy"], ["🌽", "corn"], ["🥕", "carrot"],
        ["🧄", "garlic"], ["🥔", "potato"], ["🥐", "croissant"], ["🍞", "bread"],
        ["🥨", "pretzel"], ["🧀", "cheese"], ["🥚", "egg"], ["🍳", "fried egg breakfast"],
        ["🥞", "pancakes"], ["🧇", "waffle"], ["🥓", "bacon"], ["🥩", "steak meat"],
        ["🍗", "poultry leg chicken"], ["🍔", "hamburger burger"], ["🍟", "french fries"], ["🍕", "pizza"],
        ["🌭", "hot dog"], ["🥪", "sandwich"], ["🌮", "taco"], ["🌯", "burrito"],
        ["🥗", "salad"], ["🍝", "spaghetti pasta"], ["🍜", "ramen noodles"], ["🍲", "stew pot"],
        ["🍛", "curry rice"], ["🍣", "sushi"], ["🍱", "bento box"], ["🥟", "dumpling"],
        ["🍤", "fried shrimp"], ["🍚", "rice"], ["🍿", "popcorn movie cinema"], ["🍩", "donut doughnut"],
        ["🍪", "cookie"], ["🎂", "birthday cake"], ["🍰", "shortcake slice"], ["🧁", "cupcake"],
        ["🍫", "chocolate bar"], ["🍬", "candy"], ["🍭", "lollipop"], ["🍦", "ice cream soft"],
        ["🍨", "ice cream"], ["☕", "coffee hot cafe"], ["🍵", "tea matcha"], ["🧋", "bubble tea boba"],
        ["🥤", "soda cup drink"], ["🧃", "juice box"], ["🍺", "beer mug"], ["🍻", "clinking beers cheers"],
        ["🥂", "champagne glasses cheers"], ["🍷", "wine glass"], ["🍸", "cocktail martini"], ["🍹", "tropical drink"],
      ],
    },
    {
      id: "activities",
      label: "Activities",
      icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M4.6 9h14.8"/><path d="M4.6 15h14.8"/><path d="M12 3a14 14 0 0 0 0 18"/><path d="M12 3a14 14 0 0 1 0 18"/></svg>',
      items: [
        ["⚽", "soccer football"], ["🏀", "basketball"], ["🏈", "american football"], ["⚾", "baseball"],
        ["🥎", "softball"], ["🎾", "tennis"], ["🏐", "volleyball"], ["🏉", "rugby"],
        ["🎱", "pool 8 ball"], ["🏓", "ping pong table tennis"], ["🏸", "badminton"], ["🏒", "ice hockey"],
        ["🏏", "cricket"], ["⛳", "golf"], ["🏹", "bow arrow archery"], ["🥊", "boxing glove"],
        ["🥋", "martial arts"], ["🛹", "skateboard"], ["⛷️", "skier snow"], ["🏂", "snowboard"],
        ["🏋️", "weightlifting gym"], ["🚴", "cycling bike"], ["🏆", "trophy win"], ["🥇", "gold medal first"],
        ["🥈", "silver medal"], ["🥉", "bronze medal"], ["🏅", "medal sports"], ["🎖️", "military medal"],
        ["🎫", "ticket cinema"], ["🎟️", "admission tickets"], ["🎭", "performing arts theater"], ["🎨", "art palette paint"],
        ["🎬", "clapper board movie film"], ["🎤", "microphone karaoke sing"], ["🎧", "headphones music listen"], ["🎼", "musical score"],
        ["🎹", "piano keyboard"], ["🥁", "drum"], ["🎷", "saxophone"], ["🎺", "trumpet"],
        ["🎸", "guitar rock"], ["🎻", "violin"], ["🎲", "game die dice"], ["♟️", "chess pawn"],
        ["🎯", "bullseye dart target"], ["🎳", "bowling"], ["🎮", "video game controller"], ["🕹️", "joystick arcade"],
        ["🧩", "puzzle piece"], ["🎉", "party popper confetti celebrate"], ["🎊", "confetti ball"], ["🎈", "balloon"],
        ["🎁", "gift present wrapped"], ["🎀", "ribbon bow"], ["🎆", "fireworks"], ["🎇", "sparkler"],
        ["🧨", "firecracker"], ["🪅", "pinata"], ["🎃", "jack o lantern halloween"], ["🎅", "santa claus"],
      ],
    },
    {
      id: "travel",
      label: "Travel & Places",
      icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/></svg>',
      items: [
        ["🚗", "car automobile"], ["🚕", "taxi cab"], ["🚙", "suv car"], ["🚌", "bus"],
        ["🏎️", "racing car fast"], ["🚓", "police car"], ["🚑", "ambulance"], ["🚒", "fire engine"],
        ["🚲", "bicycle bike"], ["🛵", "scooter"], ["🏍️", "motorcycle"], ["🚂", "locomotive train"],
        ["🚄", "high speed train"], ["🚇", "metro subway"], ["✈️", "airplane flight"], ["🛫", "plane departure"],
        ["🛬", "plane arrival"], ["🚀", "rocket launch space"], ["🛸", "flying saucer ufo"], ["🚁", "helicopter"],
        ["⛵", "sailboat"], ["🚢", "ship cruise"], ["⚓", "anchor"], ["⛽", "fuel pump gas"],
        ["🚦", "traffic light"], ["🗺️", "world map"], ["🧭", "compass"], ["🏔️", "snow mountain"],
        ["⛰️", "mountain"], ["🌋", "volcano"], ["🏕️", "camping tent"], ["🏖️", "beach umbrella"],
        ["🏜️", "desert"], ["🏝️", "island"], ["🏟️", "stadium"], ["🏛️", "classical building"],
        ["🏠", "house home"], ["🏡", "house garden"], ["🏢", "office building"], ["🏥", "hospital"],
        ["🏫", "school"], ["🏨", "hotel"], ["🏰", "castle"], ["🗼", "tokyo tower"],
        ["🗽", "statue of liberty"], ["⛪", "church"], ["🕌", "mosque"], ["🛕", "hindu temple"],
        ["⛩️", "shinto shrine"], ["🎡", "ferris wheel"], ["🎢", "roller coaster"], ["🌃", "night stars city"],
        ["🌆", "cityscape dusk"], ["🌇", "sunset"], ["🌉", "bridge night"], ["🌍", "globe europe africa"],
        ["🌎", "globe americas"], ["🌏", "globe asia australia"], ["🪐", "ringed planet saturn"], ["🌌", "milky way galaxy"],
        ["⏰", "alarm clock"], ["⏱️", "stopwatch"], ["⌛", "hourglass"], ["📅", "calendar"],
      ],
    },
    {
      id: "objects",
      label: "Objects",
      icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2V17h6v-.3c0-.8.4-1.5 1-2A7 7 0 0 0 12 2z"/></svg>',
      items: [
        ["⌚", "watch time"], ["📱", "mobile phone smartphone"], ["💻", "laptop computer mac"], ["⌨️", "keyboard"],
        ["🖥️", "desktop computer"], ["🖨️", "printer"], ["🖱️", "computer mouse"], ["💾", "floppy disk save retro"],
        ["💿", "cd optical disc"], ["📀", "dvd"], ["🎥", "movie camera"], ["🎞️", "film frames"],
        ["📽️", "film projector"], ["📺", "television tv"], ["📷", "camera photo"], ["📸", "camera flash"],
        ["📹", "video camera"], ["📼", "videocassette vhs"], ["🔍", "magnifying glass search"], ["🔎", "search right"],
        ["💡", "light bulb idea"], ["🔦", "flashlight"], ["🕯️", "candle"], ["💸", "money wings"],
        ["💵", "dollar banknote"], ["💰", "money bag"], ["💳", "credit card"], ["💎", "gem diamond"],
        ["📧", "email mail"], ["📩", "envelope arrow"], ["📦", "package box"], ["📝", "memo note"],
        ["📖", "open book"], ["📚", "books study"], ["📓", "notebook"], ["✏️", "pencil"],
        ["🖊️", "pen"], ["📎", "paperclip"], ["📌", "pushpin pin"], ["📍", "round pushpin"],
        ["✂️", "scissors"], ["🔒", "locked security"], ["🔓", "unlocked"], ["🔑", "key"],
        ["🔨", "hammer"], ["🔧", "wrench tool"], ["⚙️", "gear settings"], ["🧲", "magnet"],
        ["💊", "pill medicine"], ["🩹", "bandage"], ["🪞", "mirror"], ["🛍️", "shopping bags"],
        ["🕶️", "sunglasses dark"], ["👓", "glasses"], ["👕", "t-shirt"], ["👖", "jeans"],
        ["👟", "sneaker shoe"], ["🧢", "billed cap hat"], ["🎒", "backpack"], ["☂️", "umbrella rain"],
        ["☎️", "telephone classic"], ["🎙️", "studio mic"], ["📻", "radio"], ["🔔", "bell notification"],
      ],
    },
    {
      id: "symbols",
      label: "Symbols",
      icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/></svg>',
      items: [
        ["❤️", "red heart love"], ["🧡", "orange heart"], ["💛", "yellow heart"], ["💚", "green heart"],
        ["💙", "blue heart"], ["💜", "purple heart"], ["🖤", "black heart"], ["🤍", "white heart"],
        ["🤎", "brown heart"], ["🩷", "pink heart"], ["🩵", "light blue heart"], ["🩶", "grey heart"],
        ["💔", "broken heart"], ["❤️‍🔥", "heart on fire passion"], ["💕", "two hearts"], ["💞", "revolving hearts"],
        ["💓", "beating heart"], ["💗", "growing heart"], ["💖", "sparkling heart"], ["💘", "heart arrow cupid"],
        ["💝", "heart ribbon"], ["💟", "heart decoration"], ["❣️", "heart exclamation"], ["✨", "sparkles magic shiny"],
        ["💫", "dizzy star"], ["💥", "collision boom"], ["💢", "anger symbol"], ["💦", "sweat droplets"],
        ["💨", "dashing away wind"], ["💤", "zzz sleep"], ["💯", "hundred 100 perfect"], ["🎵", "musical note"],
        ["🎶", "musical notes"], ["➕", "plus add"], ["➖", "minus"], ["✖️", "multiply cross"],
        ["➗", "divide"], ["♾️", "infinity"], ["‼️", "double exclamation"], ["⁉️", "exclamation question"],
        ["❓", "question mark"], ["❗", "exclamation mark"], ["⚠️", "warning alert"], ["🚫", "prohibited no"],
        ["⛔", "no entry"], ["☢️", "radioactive"], ["♻️", "recycling"], ["✅", "check mark yes done"],
        ["☑️", "ballot box check"], ["✔️", "check"], ["❌", "cross mark no"], ["🔴", "red circle"],
        ["🟠", "orange circle"], ["🟡", "yellow circle"], ["🟢", "green circle"], ["🔵", "blue circle"],
        ["🟣", "purple circle"], ["⚫", "black circle"], ["⚪", "white circle"], ["🔺", "red triangle"],
        ["▶️", "play button"], ["⏸️", "pause button"], ["⏹️", "stop button"], ["⏭️", "next track"],
        ["🔁", "repeat loop"], ["🔀", "shuffle"], ["🔇", "muted speaker"], ["🔊", "speaker high"],
        ["💬", "speech bubble chat"], ["💭", "thought bubble"], ["©️", "copyright"], ["®️", "registered"],
      ],
    },
    {
      id: "flags",
      label: "Flags",
      icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>',
      items: [
        ["🏁", "checkered flag finish race"], ["🚩", "red flag"], ["🏳️", "white flag"], ["🏴", "black flag"],
        ["🏳️‍🌈", "rainbow pride flag"], ["🏳️‍⚧️", "transgender flag"], ["🏴‍☠️", "pirate flag"],
        ["🇺🇸", "united states usa america"], ["🇬🇧", "united kingdom uk britain"], ["🇨🇦", "canada"], ["🇮🇳", "india"],
        ["🇦🇺", "australia"], ["🇯🇵", "japan"], ["🇰🇷", "south korea"], ["🇨🇳", "china"],
        ["🇩🇪", "germany"], ["🇫🇷", "france"], ["🇮🇹", "italy"], ["🇪🇸", "spain"],
        ["🇵🇹", "portugal"], ["🇳🇱", "netherlands"], ["🇧🇪", "belgium"], ["🇨🇭", "switzerland"],
        ["🇸🇪", "sweden"], ["🇳🇴", "norway"], ["🇩🇰", "denmark"], ["🇫🇮", "finland"],
        ["🇵🇱", "poland"], ["🇺🇦", "ukraine"], ["🇮🇪", "ireland"], ["🇬🇷", "greece"],
        ["🇹🇷", "turkey"], ["🇷🇺", "russia"], ["🇧🇷", "brazil"], ["🇲🇽", "mexico"],
        ["🇦🇷", "argentina"], ["🇨🇱", "chile"], ["🇨🇴", "colombia"], ["🇵🇪", "peru"],
        ["🇿🇦", "south africa"], ["🇪🇬", "egypt"], ["🇳🇬", "nigeria"], ["🇰🇪", "kenya"],
        ["🇸🇦", "saudi arabia"], ["🇦🇪", "united arab emirates uae"], ["🇮🇱", "israel"], ["🇵🇰", "pakistan"],
        ["🇧🇩", "bangladesh"], ["🇱🇰", "sri lanka"], ["🇳🇵", "nepal"], ["🇹🇭", "thailand"],
        ["🇻🇳", "vietnam"], ["🇮🇩", "indonesia"], ["🇵🇭", "philippines"], ["🇲🇾", "malaysia"],
        ["🇸🇬", "singapore"], ["🇭🇰", "hong kong"], ["🇹🇼", "taiwan"], ["🇳🇿", "new zealand"],
      ],
    },
  ];

  const DM_EMOJI_LABEL_MAP = new Map();
  DM_EMOJI_CATEGORIES.forEach((cat) => {
    if (cat.id === "recent") return;
    cat.items.forEach(([emoji, kw]) => {
      if (!DM_EMOJI_LABEL_MAP.has(emoji)) DM_EMOJI_LABEL_MAP.set(emoji, kw);
    });
  });

  function loadRecentEmojis() {
    try {
      const raw = localStorage.getItem(RECENT_EMOJIS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter((e) => typeof e === "string" && e.length > 0).slice(0, 24);
        }
      }
    } catch (_) {}
    return [...DEFAULT_RECENT_EMOJIS];
  }

  function recordRecentEmoji(emoji) {
    if (!emoji) return;
    const prev = loadRecentEmojis().filter((e) => e !== emoji);
    const next = [emoji, ...prev].slice(0, 24);
    try {
      localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next));
    } catch (_) {}
    refreshRecentEmojiSection();
  }

  function emojiToCodepoints(emoji, stripFe0f = false) {
    const cps = [];
    for (const ch of String(emoji || "")) {
      const cp = ch.codePointAt(0);
      if (cp == null) continue;
      if (stripFe0f && cp === 0xfe0f) continue;
      cps.push(cp.toString(16).padStart(4, "0"));
    }
    return cps.join("-");
  }

  function createAppleEmojiVisual(emoji, className = "dm-emoji-img") {
    const hex = emojiToCodepoints(emoji, false);
    if (!hex) {
      const fallback = document.createElement("span");
      fallback.className = "dm-emoji-fallback";
      fallback.textContent = emoji;
      return fallback;
    }
    const img = document.createElement("img");
    img.className = className;
    img.src = `${APPLE_EMOJI_CDN}${hex}.png`;
    img.alt = emoji;
    img.loading = "lazy";
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("error", function handleEmojiErr() {
      const noFe0f = emojiToCodepoints(emoji, true);
      if (!img.dataset.retriedNoFe0f && noFe0f && noFe0f !== hex) {
        img.dataset.retriedNoFe0f = "1";
        img.src = `${APPLE_EMOJI_CDN}${noFe0f}.png`;
        return;
      }
      img.removeEventListener("error", handleEmojiErr);
      const fallback = document.createElement("span");
      fallback.className = "dm-emoji-fallback";
      fallback.textContent = emoji;
      fallback.setAttribute("aria-hidden", "true");
      if (img.parentNode) img.parentNode.replaceChild(fallback, img);
    });
    return img;
  }

  function insertDmEmoji(emoji) {
    if (!dmMessageInput || !emoji) return;
    const start = dmMessageInput.selectionStart ?? dmMessageInput.value.length;
    const end = dmMessageInput.selectionEnd ?? dmMessageInput.value.length;
    dmMessageInput.value =
      dmMessageInput.value.slice(0, start) + emoji + dmMessageInput.value.slice(end);
    const cursor = start + emoji.length;
    dmMessageInput.focus();
    try {
      dmMessageInput.setSelectionRange(cursor, cursor);
    } catch (_) {}
    resizeDmComposerInput();
    recordRecentEmoji(emoji);
  }

  function createDmEmojiButton(emoji, keywords = "") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dm-emoji-item";
    btn.dataset.emoji = emoji;
    const cleanTitle = (keywords || DM_EMOJI_LABEL_MAP.get(emoji) || "").split(" ").slice(0, 3).join(" ");
    btn.title = cleanTitle || emoji;
    btn.setAttribute("aria-label", cleanTitle || emoji);
    btn.appendChild(createAppleEmojiVisual(emoji, "dm-emoji-img"));
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      insertDmEmoji(emoji);
    });
    return btn;
  }

  let dmEmojiPickerReady = false;
  let dmEmojiTabScrollLockUntil = 0;

  function setActiveDmEmojiTab(catId) {
    if (!dmEmojiTabs) return;
    dmEmojiTabs.querySelectorAll(".dm-emoji-tab-btn").forEach((btn) => {
      const active = btn.dataset.cat === catId;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function refreshRecentEmojiSection() {
    if (!dmEmojiGrid) return;
    const sectionGrid = dmEmojiGrid.querySelector('.dm-emoji-section[data-cat="recent"] .dm-emoji-grid');
    if (!sectionGrid) return;
    sectionGrid.innerHTML = "";
    loadRecentEmojis().forEach((emoji) => {
      sectionGrid.appendChild(createDmEmojiButton(emoji, DM_EMOJI_LABEL_MAP.get(emoji) || ""));
    });
  }

  function renderDmEmojiSections(query = "") {
    if (!dmEmojiGrid) return;
    const q = String(query || "").trim().toLowerCase();
    dmEmojiGrid.innerHTML = "";

    if (q) {
      const seen = new Set();
      const matches = [];
      DM_EMOJI_CATEGORIES.forEach((cat) => {
        if (cat.id === "recent") return;
        cat.items.forEach(([emoji, kw]) => {
          if (seen.has(emoji)) return;
          if (emoji.includes(q) || kw.toLowerCase().includes(q)) {
            seen.add(emoji);
            matches.push([emoji, kw]);
          }
        });
      });

      if (dmEmojiEmpty) dmEmojiEmpty.hidden = matches.length > 0;
      if (matches.length > 0) {
        const sec = document.createElement("div");
        sec.className = "dm-emoji-section";
        sec.dataset.cat = "search";

        const title = document.createElement("div");
        title.className = "dm-emoji-section-title";
        title.textContent = `Search Results (${matches.length})`;
        sec.appendChild(title);

        const grid = document.createElement("div");
        grid.className = "dm-emoji-grid";
        matches.forEach(([emoji, kw]) => grid.appendChild(createDmEmojiButton(emoji, kw)));
        sec.appendChild(grid);
        dmEmojiGrid.appendChild(sec);
      }
      if (dmEmojiScroll) dmEmojiScroll.scrollTop = 0;
      return;
    }

    if (dmEmojiEmpty) dmEmojiEmpty.hidden = true;
    DM_EMOJI_CATEGORIES.forEach((cat) => {
      const sec = document.createElement("div");
      sec.className = "dm-emoji-section";
      sec.dataset.cat = cat.id;

      const title = document.createElement("div");
      title.className = "dm-emoji-section-title";
      title.textContent = cat.label;
      sec.appendChild(title);

      const grid = document.createElement("div");
      grid.className = "dm-emoji-grid";
      const entries =
        cat.id === "recent"
          ? loadRecentEmojis().map((e) => [e, DM_EMOJI_LABEL_MAP.get(e) || ""])
          : cat.items;
      entries.forEach(([emoji, kw]) => grid.appendChild(createDmEmojiButton(emoji, kw)));
      sec.appendChild(grid);
      dmEmojiGrid.appendChild(sec);
    });
    setActiveDmEmojiTab("recent");
  }

  function ensureDmEmojiPickerReady() {
    if (dmEmojiPickerReady || !dmEmojiGrid) return;
    dmEmojiPickerReady = true;

    if (dmEmojiTabs) {
      dmEmojiTabs.innerHTML = "";
      DM_EMOJI_CATEGORIES.forEach((cat, idx) => {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = `dm-emoji-tab-btn${idx === 0 ? " is-active" : ""}`;
        tab.dataset.cat = cat.id;
        tab.title = cat.label;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-label", cat.label);
        tab.setAttribute("aria-selected", idx === 0 ? "true" : "false");
        tab.innerHTML = cat.icon;
        tab.addEventListener("click", (e) => {
          e.stopPropagation();
          if (dmEmojiSearch && dmEmojiSearch.value) {
            dmEmojiSearch.value = "";
            renderDmEmojiSections("");
          }
          const target = dmEmojiGrid.querySelector(`.dm-emoji-section[data-cat="${cat.id}"]`);
          if (target && dmEmojiScroll) {
            dmEmojiTabScrollLockUntil = Date.now() + 420;
            setActiveDmEmojiTab(cat.id);
            dmEmojiScroll.scrollTo({
              top: Math.max(0, target.offsetTop - 4),
              behavior: document.body.classList.contains("reduced-motion") ? "auto" : "smooth",
            });
          }
        });
        dmEmojiTabs.appendChild(tab);
      });
    }

    renderDmEmojiSections("");

    dmEmojiSearch?.addEventListener("input", () => {
      renderDmEmojiSections(dmEmojiSearch.value);
    });

    dmEmojiSearch?.addEventListener("click", (e) => e.stopPropagation());

    dmEmojiScroll?.addEventListener("scroll", () => {
      if (Date.now() < dmEmojiTabScrollLockUntil) return;
      if (dmEmojiSearch?.value.trim()) return;
      const top = dmEmojiScroll.scrollTop + 26;
      const sections = dmEmojiGrid.querySelectorAll(".dm-emoji-section[data-cat]");
      let activeId = "recent";
      sections.forEach((sec) => {
        if (sec.offsetTop <= top) activeId = sec.dataset.cat || activeId;
      });
      setActiveDmEmojiTab(activeId);
    });
  }

  function extractEmojis(text) {
    const raw = String(text || "");
    if (!raw) return [];
    const emojiTestRe = /(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]{2}|\u20E3)/u;
    const results = [];
    try {
      if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
        const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        for (const part of segmenter.segment(raw)) {
          const seg = part.segment;
          if (!seg || /^[0-9#*]$/.test(seg)) continue;
          if (emojiTestRe.test(seg)) {
            results.push(seg);
          }
        }
        return results;
      }
    } catch (_) {}
    try {
      const re = /(?:[\u{1F1E6}-\u{1F1FF}]{2}|\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*|[0-9#*]\uFE0F?\u20E3)/gu;
      const matched = raw.match(re) || [];
      return matched.filter((seg) => seg && !/^[0-9#*]$/.test(seg));
    } catch (_) {
      return [];
    }
  }

  function triggerDmEmojiBurst(emojis, targetRow) {
    if (!dmChatActive || !Array.isArray(emojis) || emojis.length < 2) return;
    if (document.body.classList.contains("reduced-motion")) return;

    const bubble = targetRow?.querySelector?.(".dm-bubble");
    if (bubble) {
      bubble.classList.remove("is-emoji-burst");
      void bubble.offsetWidth;
      bubble.classList.add("is-emoji-burst");
      const clearBounce = () => {
        bubble.classList.remove("is-emoji-burst");
        bubble.removeEventListener("animationend", clearBounce);
      };
      bubble.addEventListener("animationend", clearBounce);
      setTimeout(clearBounce, 700);
    }

    const isMine = Boolean(targetRow?.classList?.contains("mine"));
    const layer = document.createElement("div");
    layer.className = "dm-emoji-burst-layer";
    layer.setAttribute("aria-hidden", "true");

    const count = Math.min(10, Math.max(6, emojis.length * 2 + 2));
    let remaining = count;

    const removeLayer = () => {
      if (layer.parentNode) layer.parentNode.removeChild(layer);
    };

    for (let i = 0; i < count; i++) {
      const emoji = emojis[i % emojis.length];
      const particle = document.createElement("span");
      particle.className = "dm-emoji-burst-particle";

      const spread = (i / Math.max(1, count - 1)) - 0.5;
      const baseLeft = isMine ? 68 : 30;
      const leftPct = Math.max(8, Math.min(92, baseLeft + spread * 38 + (Math.random() * 10 - 5)));
      const driftX = `${Math.round(spread * 70 + (Math.random() * 34 - 17))}px`;
      const riseY = `${Math.round(180 + Math.random() * 130)}px`;
      const rot = `${Math.round(Math.random() * 44 - 22)}deg`;
      const scale = (0.85 + Math.random() * 0.5).toFixed(2);
      const delayMs = Math.round(i * 32 + Math.random() * 90);
      const durMs = Math.round(1250 + Math.random() * 300);

      particle.style.left = `${leftPct}%`;
      particle.style.setProperty("--burst-x", driftX);
      particle.style.setProperty("--burst-y", riseY);
      particle.style.setProperty("--burst-rot", rot);
      particle.style.setProperty("--burst-scale", scale);
      particle.style.animationDelay = `${delayMs}ms`;
      particle.style.animationDuration = `${durMs}ms`;

      particle.appendChild(createAppleEmojiVisual(emoji, "dm-emoji-burst-img"));
      particle.addEventListener("animationend", () => {
        if (particle.parentNode) particle.parentNode.removeChild(particle);
        remaining -= 1;
        if (remaining <= 0) removeLayer();
      });
      layer.appendChild(particle);
    }

    dmChatActive.appendChild(layer);
    setTimeout(removeLayer, 2200);
  }

  function maybeTriggerDmEmojiBurst(text, targetRow) {
    if (!text) return;
    const emojis = extractEmojis(text);
    if (emojis.length >= 2) {
      triggerDmEmojiBurst(emojis, targetRow);
    }
  }

  function getAvatarInitials(name) {
    const clean = String(name || "J").trim();
    if (!clean) return "J";
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }

  function getAvatarGradient(seed) {
    const str = String(seed || "jam");
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    }
    return DM_AVATAR_GRADIENTS[hash % DM_AVATAR_GRADIENTS.length];
  }

  function renderDmAvatarWrap(wrapEl, conv = {}) {
    if (!wrapEl) return;
    wrapEl.innerHTML = "";

    if (conv.isSavedMessages) {
      const badge = document.createElement("div");
      badge.className = "dm-avatar-initial dm-avatar-saved";
      badge.innerHTML =
        '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2z"/></svg>';
      wrapEl.appendChild(badge);
      return;
    }

    const fallback = document.createElement("div");
    fallback.className = "dm-avatar-initial";
    fallback.style.background = getAvatarGradient(conv.userId || conv.friendId || conv.fullName);
    fallback.textContent = getAvatarInitials(conv.fullName);

    const pic = typeof conv.profilePic === "string" ? conv.profilePic.trim() : "";
    if (pic) {
      const img = document.createElement("img");
      img.className = "dm-avatar-img";
      img.alt = conv.fullName || "Friend";
      img.src = resolveAssetSrc(pic, "img/dev.jpg");
      img.addEventListener("error", () => {
        if (img.parentNode === wrapEl) {
          wrapEl.replaceChild(fallback, img);
        }
      });
      wrapEl.appendChild(img);
    } else {
      wrapEl.appendChild(fallback);
    }
  }

  function sanitizeDmMediaSrc(raw) {
    if (typeof raw !== "string" || !raw.trim()) return "";
    const clean = raw.trim();
    if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(clean)) {
      return clean;
    }
    return sanitizeSafeUrl(clean);
  }

  function formatDmSidebarTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return formatTimestamp(ts);
    }
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function formatDmLastSeen(conv) {
    if (!conv) return "";
    if (conv.isSavedMessages) return "Saved notes & media";
    if (dmTypingUserId && dmTypingUserId === conv.friendId) return "Typing...";
    if (conv.isOnline) return "Online";
    if (!conv.lastSeenAt) return "Last seen recently";
    const d = new Date(conv.lastSeenAt);
    if (Number.isNaN(d.getTime())) return "Last seen recently";
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return `Last seen today at ${formatTimestamp(conv.lastSeenAt)}`;
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) {
      return `Last seen yesterday at ${formatTimestamp(conv.lastSeenAt)}`;
    }
    return `Last seen ${d.toLocaleDateString([], { month: "short", day: "numeric" })}`;
  }

  function formatDmPreviewText(lastMsg, isSaved) {
    if (!lastMsg) return isSaved ? "Save notes, links & media" : "No messages yet";
    const prefix =
      !isSaved && currentUser && lastMsg.senderId === currentUser.userId ? "You: " : "";
    if (lastMsg.text) {
      if (/\/room\/\d{6}\b/.test(lastMsg.text)) {
        return `${prefix}Watch party invite`;
      }
      return `${prefix}${lastMsg.text}`;
    }
    if (lastMsg.mediaUrl) {
      return `${prefix}${lastMsg.mediaUrl.startsWith("data:") ? "Photo" : "GIF"}`;
    }
    return `${prefix}Message`;
  }

  function isViewingDmConversation(otherId) {
    if (!activeSocialView || !activeDmFriendId || !currentUser) return false;
    if (activeDmFriendId === "saved") {
      return otherId === "saved" || otherId === currentUser.userId;
    }
    return activeDmFriendId === otherId;
  }

  function getCleanDmUserSearchQuery(raw) {
    return String(raw || "").trim().replace(/^@+/, "").trim();
  }

  function getLiveUserRelationship(person) {
    const uid = person?.userId;
    if (!uid) return "none";
    if (Array.isArray(currentUser?.friends) && currentUser.friends.includes(uid)) {
      return "friend";
    }
    if (
      Array.isArray(currentUser?.sentFriendRequests) &&
      currentUser.sentFriendRequests.includes(uid)
    ) {
      return "sent";
    }
    if (
      Array.isArray(currentUser?.friendRequests) &&
      currentUser.friendRequests.some((r) => r?.fromUserId === uid)
    ) {
      return "incoming";
    }
    return person?.relationship || "none";
  }

  function sendFriendRequestFromSearch(person, actionBtn) {
    const targetId = person?.userId;
    if (!currentUser?.userId || !targetId || targetId === currentUser.userId) return;
    const prevSent = Array.isArray(currentUser.sentFriendRequests)
      ? [...currentUser.sentFriendRequests]
      : [];
    if (actionBtn) actionBtn.disabled = true;

    socket.emit(
      "friend-request-send",
      { fromUserId: currentUser.userId, toUserId: targetId },
      (ack) => {
        if (!currentUser) return;
        if (!ack?.ok) {
          if (actionBtn) actionBtn.disabled = false;
          showGlobalToast(ack?.error || "Could not send friend request.");
          return;
        }
        if (ack.status === "friends") {
          const prevFriends = Array.isArray(currentUser.friends) ? currentUser.friends : [];
          if (!prevFriends.includes(targetId)) {
            currentUser.friends = [...prevFriends, targetId];
          }
          currentUser.sentFriendRequests = prevSent.filter((id) => id !== targetId);
          person.relationship = "friend";
          localStorage.setItem("jamming_user", JSON.stringify(currentUser));
          if (actionBtn) {
            actionBtn.textContent = "Friends";
            actionBtn.disabled = true;
          }
          loadDmConversations();
        } else {
          if (!prevSent.includes(targetId)) {
            currentUser.sentFriendRequests = [...prevSent, targetId];
          }
          person.relationship = "sent";
          localStorage.setItem("jamming_user", JSON.stringify(currentUser));
          if (actionBtn) {
            actionBtn.textContent = "Requested";
            actionBtn.disabled = true;
          }
        }
        if (profileViewModal?.classList.contains("active") && profileViewTargetUser?.userId === targetId) {
          updateProfileFriendButton();
        }
      }
    );
  }

  async function fetchGlobalUserSearch(cleanQuery) {
    if (!currentUser?.userId || cleanQuery.length < 2) return;
    const seq = ++dmUserSearchSeq;
    try {
      const res = await fetch(
        `/api/users/search?userId=${encodeURIComponent(currentUser.userId)}&q=${encodeURIComponent(cleanQuery)}`,
        { credentials: "include", headers: { "x-user-id": currentUser.userId } }
      );
      if (!res.ok || seq !== dmUserSearchSeq) return;
      const data = await res.json().catch(() => null);
      if (seq !== dmUserSearchSeq) return;
      const activeClean = getCleanDmUserSearchQuery(dmSearchInput?.value);
      if (activeClean !== cleanQuery) return;
      dmLastUserSearchQuery = cleanQuery;
      dmGlobalUserResults = Array.isArray(data?.users) ? data.users : [];
      renderDmConversationList();
    } catch (_) {}
  }

  function handleDmSearchInput() {
    renderDmConversationList();
    clearTimeout(dmUserSearchTimer);
    const cleanQ = getCleanDmUserSearchQuery(dmSearchInput?.value);
    if (!currentUser?.userId || cleanQ.length < 2) {
      dmUserSearchSeq++;
    try { dmMainFetchController?.abort(); } catch (_) {}
    try { dmRoomFetchController?.abort(); } catch (_) {}
    dmMessagesCache.clear();
      dmLastUserSearchQuery = "";
      if (dmGlobalUserResults.length > 0) {
        dmGlobalUserResults = [];
        renderDmConversationList();
      }
      return;
    }
    if (cleanQ === dmLastUserSearchQuery) return;
    dmUserSearchTimer = setTimeout(() => {
      fetchGlobalUserSearch(cleanQ);
    }, 260);
  }

  function renderDmConversationList() {
    if (!dmConversationList) return;
    const query = (dmSearchInput?.value || "").trim().toLowerCase();
    const cleanUserQuery = getCleanDmUserSearchQuery(dmSearchInput?.value).toLowerCase();
    const items = [];
    if (dmSavedConversation) items.push(dmSavedConversation);
    items.push(...dmConversations);

    const filtered = query
      ? items.filter((c) => {
          const name = (c.fullName || "").toLowerCase();
          const nick = getDmDisplayName(c).toLowerCase();
          const uname = (c.username || "").toLowerCase();
          const preview = (c.lastMessage?.text || "").toLowerCase();
          return (
            name.includes(query) ||
            nick.includes(query) ||
            uname.includes(query) ||
            (cleanUserQuery && uname.includes(cleanUserQuery)) ||
            preview.includes(query)
          );
        })
      : items;

    const existingConvUserIds = new Set(
      dmConversations.map((c) => c.friendId || c.userId).filter(Boolean)
    );
    const peopleResults =
      cleanUserQuery.length >= 2
        ? dmGlobalUserResults.filter(
            (u) =>
              u &&
              u.userId &&
              u.userId !== currentUser?.userId &&
              !existingConvUserIds.has(u.userId)
          )
        : [];

    dmConversationList.innerHTML = "";

    if (filtered.length === 0 && peopleResults.length === 0) {
      const empty = document.createElement("div");
      empty.className = "dm-conv-empty-hint";
      empty.textContent = "No matching conversations.";
      dmConversationList.appendChild(empty);
      if (roomSocialPopup && !roomSocialPopup.hidden) {
        renderRoomSocialConversationList();
      }
      return;
    }

    filtered.forEach((conv) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = `dm-conv-item ${isViewingDmConversation(conv.friendId) ? "active" : ""}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", isViewingDmConversation(conv.friendId) ? "true" : "false");

      const avatarWrap = document.createElement("div");
      avatarWrap.className = "dm-avatar-wrap";
      renderDmAvatarWrap(avatarWrap, conv);

      const body = document.createElement("div");
      body.className = "dm-conv-body";

      const top = document.createElement("div");
      top.className = "dm-conv-top";

      const nameEl = document.createElement("span");
      nameEl.className = "dm-conv-name";
      nameEl.textContent = getDmDisplayName(conv);

      const metaRight = document.createElement("span");
      metaRight.className = "dm-conv-meta-right";

      const timeEl = document.createElement("span");
      timeEl.className = "dm-conv-time";
      timeEl.textContent = formatDmSidebarTime(conv.lastMessage?.createdAt);
      metaRight.appendChild(timeEl);

      top.appendChild(nameEl);
      top.appendChild(metaRight);

      const bottom = document.createElement("div");
      bottom.className = "dm-conv-bottom";

      const previewEl = document.createElement("span");
      previewEl.className = "dm-conv-preview";
      previewEl.textContent = formatDmPreviewText(conv.lastMessage, conv.isSavedMessages);
      bottom.appendChild(previewEl);

      if (!conv.isSavedMessages && conv.unreadCount > 0) {
        const badge = document.createElement("span");
        badge.className = "dm-unread-badge";
        badge.textContent = String(conv.unreadCount);
        bottom.appendChild(badge);
      }

      body.appendChild(top);
      body.appendChild(bottom);

      row.appendChild(avatarWrap);
      row.appendChild(body);
      row.addEventListener("click", () => {
        navigateTo(getDmRoutePath(conv));
      });

      dmConversationList.appendChild(row);
    });

    if (peopleResults.length > 0) {
      const sectionLabel = document.createElement("div");
      sectionLabel.className = "dm-search-section-label";
      sectionLabel.textContent = "People on Jamming";
      dmConversationList.appendChild(sectionLabel);

      peopleResults.forEach((person) => {
        const row = document.createElement("div");
        row.className = "dm-conv-item dm-user-search-item";
        row.setAttribute("role", "button");
        row.tabIndex = 0;

        const avatarWrap = document.createElement("div");
        avatarWrap.className = "dm-avatar-wrap";
        renderDmAvatarWrap(avatarWrap, person);

        const body = document.createElement("div");
        body.className = "dm-conv-body";

        const top = document.createElement("div");
        top.className = "dm-conv-top";

        const nameEl = document.createElement("span");
        nameEl.className = "dm-conv-name";
        nameEl.textContent = person.fullName || "Jammer";
        top.appendChild(nameEl);

        const bottom = document.createElement("div");
        bottom.className = "dm-conv-bottom";

        const subtitleEl = document.createElement("span");
        subtitleEl.className = "dm-conv-preview";
        const cleanUname = String(person.username || "").trim().replace(/^@+/, "");
        subtitleEl.textContent = cleanUname ? `@${cleanUname}` : "Jamming member";
        bottom.appendChild(subtitleEl);

        body.appendChild(top);
        body.appendChild(bottom);

        const actionBtn = document.createElement("button");
        actionBtn.type = "button";
        actionBtn.className = "dm-user-add-btn";
        const rel = getLiveUserRelationship(person);
        if (rel === "sent") {
          actionBtn.textContent = "Requested";
          actionBtn.disabled = true;
        } else if (rel === "incoming") {
          actionBtn.textContent = "Accept";
          actionBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            respondToFriendRequest(person.userId, "accept", actionBtn, null, {
              fallbackName: person.fullName,
              onSuccess: () => {
                person.relationship = "friend";
                loadDmConversations();
              },
            });
          });
        } else if (rel === "friend") {
          actionBtn.textContent = "Friends";
          actionBtn.disabled = true;
        } else {
          actionBtn.textContent = "Add";
          actionBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            sendFriendRequestFromSearch(person, actionBtn);
          });
        }

        row.appendChild(avatarWrap);
        row.appendChild(body);
        row.appendChild(actionBtn);
        row.addEventListener("click", () => {
          openOtherUserProfileModal(person);
        });
        row.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openOtherUserProfileModal(person);
          }
        });

        dmConversationList.appendChild(row);
      });
    }

    if (!query && dmConversations.length === 0) {
      const hint = document.createElement("div");
      hint.className = "dm-conv-empty-hint";
      hint.textContent = "Add friends from a watch-party room to start chatting.";
      dmConversationList.appendChild(hint);
    }
    if (roomSocialPopup && !roomSocialPopup.hidden) {
      renderRoomSocialConversationList();
    }
  }

  function isViewingRoomSocialFriend(otherId) {
    if (!roomSocialPopup || roomSocialPopup.hidden || !roomSocialFriendId || !currentUser) return false;
    if (roomSocialFriendId === "saved") {
      return otherId === "saved" || otherId === currentUser.userId;
    }
    return roomSocialFriendId === otherId;
  }

  function closeRoomSocialPopup() {
    if (!roomSocialPopup) return;
    roomSocialPopup.hidden = true;
    roomSocialFriendId = null;
    roomSocialFriend = null;
    roomSocialMessages = [];
    roomSocialLoadSeq++;
    roomSocialRenderedIds.clear();
    if (roomSocialListView) roomSocialListView.hidden = false;
    if (roomSocialChatView) roomSocialChatView.hidden = true;
    if (roomSocialMessagesEl) roomSocialMessagesEl.innerHTML = "";
    if (roomSocialMessageInput) roomSocialMessageInput.value = "";
  }

  function returnToRoomSocialList() {
    roomSocialFriendId = null;
    roomSocialFriend = null;
    roomSocialMessages = [];
    roomSocialLoadSeq++;
    roomSocialRenderedIds.clear();
    if (roomSocialMessagesEl) roomSocialMessagesEl.innerHTML = "";
    if (roomSocialMessageInput) roomSocialMessageInput.value = "";
    if (roomSocialChatView) roomSocialChatView.hidden = true;
    if (roomSocialListView) roomSocialListView.hidden = false;
    renderRoomSocialConversationList();
  }

  function renderRoomSocialConversationList() {
    if (!roomSocialConvList) return;
    const items = [];
    if (dmSavedConversation) items.push(dmSavedConversation);
    items.push(...dmConversations);

    roomSocialConvList.innerHTML = "";
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "room-social-empty-hint";
      empty.textContent = "No conversations yet.";
      roomSocialConvList.appendChild(empty);
      return;
    }

    items.forEach((conv) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "room-social-conv-item";
      row.setAttribute("role", "option");

      const avatarWrap = document.createElement("div");
      avatarWrap.className = "dm-avatar-wrap";
      renderDmAvatarWrap(avatarWrap, conv);

      const body = document.createElement("div");
      body.className = "room-social-conv-body";

      const top = document.createElement("div");
      top.className = "room-social-conv-top";

      const nameEl = document.createElement("span");
      nameEl.className = "room-social-conv-name";
      nameEl.textContent = getDmDisplayName(conv);

      const timeEl = document.createElement("span");
      timeEl.className = "room-social-conv-time";
      timeEl.textContent = formatDmSidebarTime(conv.lastMessage?.createdAt);
      top.appendChild(nameEl);
      top.appendChild(timeEl);

      const bottom = document.createElement("div");
      bottom.className = "room-social-conv-bottom";

      const previewEl = document.createElement("span");
      previewEl.className = "room-social-conv-preview";
      previewEl.textContent = formatDmPreviewText(conv.lastMessage, conv.isSavedMessages);
      bottom.appendChild(previewEl);

      if (!conv.isSavedMessages && conv.unreadCount > 0) {
        const badge = document.createElement("span");
        badge.className = "room-social-unread-badge";
        badge.textContent = String(conv.unreadCount);
        bottom.appendChild(badge);
      }

      body.appendChild(top);
      body.appendChild(bottom);
      row.appendChild(avatarWrap);
      row.appendChild(body);
      row.addEventListener("click", () => {
        openRoomSocialChat(conv.friendId);
      });
      roomSocialConvList.appendChild(row);
    });
  }

  function appendRoomSocialMessage(msg, shouldScroll = false) {
    if (!roomSocialMessagesEl || !msg || !msg._id) return;
    if (roomSocialRenderedIds.has(msg._id)) return;
    roomSocialRenderedIds.add(msg._id);

    const isMine = Boolean(currentUser?.userId && msg.senderId === currentUser.userId);
    const emojiOnly = isDmEmojiOnly(msg);

    const row = document.createElement("div");
    row.className = `room-social-msg-row ${isMine ? "mine" : "theirs"}`;
    row.dataset.roomDmId = msg._id;

    const bubble = document.createElement("div");
    bubble.className = `room-social-bubble ${isMine ? "mine" : "theirs"}${emojiOnly ? " is-emoji-only" : ""}`;

    if (msg.replyTo && (msg.replyTo.text || msg.replyTo.senderName)) {
      const qBox = document.createElement("div");
      qBox.className = "room-social-msg-quote";
      qBox.textContent = `${msg.replyTo.senderName ? `${msg.replyTo.senderName}: ` : ""}${msg.replyTo.text || ""}`;
      bubble.appendChild(qBox);
    }

    const safeMedia = sanitizeDmMediaSrc(msg.mediaUrl);
    if (safeMedia) {
      const img = document.createElement("img");
      img.className = "room-social-msg-media";
      img.src = safeMedia;
      img.alt = "Attachment";
      bubble.appendChild(img);
    }

    if (msg.text) {
      const txtEl = document.createElement("div");
      txtEl.className = "room-social-msg-text";
      txtEl.textContent = msg.text;
      bubble.appendChild(txtEl);
    }

    const timeEl = document.createElement("span");
    timeEl.className = "room-social-msg-time";
    timeEl.textContent = formatTimestamp(msg.createdAt || new Date().toISOString());
    bubble.appendChild(timeEl);

    row.appendChild(bubble);
    roomSocialMessagesEl.appendChild(row);
    if (shouldScroll) {
      roomSocialMessagesEl.scrollTop = roomSocialMessagesEl.scrollHeight;
    }
  }

  function renderRoomSocialMessages() {
    if (!roomSocialMessagesEl) return;
    roomSocialMessagesEl.innerHTML = "";
    roomSocialRenderedIds.clear();
    roomSocialMessages.forEach((m) => appendRoomSocialMessage(m, false));
    roomSocialMessagesEl.scrollTop = roomSocialMessagesEl.scrollHeight;
  }

  async function openRoomSocialChat(rawFriendId) {
    if (!currentUser?.userId || !rawFriendId || !roomSocialPopup) return;
    const seq = ++roomSocialLoadSeq;
    const resolved = resolveDmConversationTarget(rawFriendId);
    const lookupParam = resolved
      ? resolved.isSavedMessages
        ? "saved"
        : resolved.friendId
      : String(rawFriendId || "").trim().replace(/^@+/, "");

    roomSocialFriendId = lookupParam === currentUser.userId ? "saved" : lookupParam;
    roomSocialFriend = resolved || null;
    if (roomSocialListView) roomSocialListView.hidden = true;
    if (roomSocialChatView) roomSocialChatView.hidden = false;
    if (resolved) {
      renderDmAvatarWrap(roomSocialChatAvatarWrap, resolved);
      if (roomSocialChatName) roomSocialChatName.textContent = getDmDisplayName(resolved);
    }

    try {
      const res = await fetch(
        `/api/dm/${encodeURIComponent(lookupParam)}?userId=${encodeURIComponent(currentUser.userId)}&limit=${DM_PAGE_SIZE}`,
        {
          credentials: "include",
          headers: { "x-user-id": currentUser.userId },
          signal: (() => {
            try { dmRoomFetchController?.abort(); } catch (_) {}
            dmRoomFetchController = typeof AbortController === "function" ? new AbortController() : null;
            return dmRoomFetchController?.signal;
          })(),
        }
      );
      if (seq !== roomSocialLoadSeq || roomSocialPopup.hidden) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.friend) {
        showGlobalToast(data.error || "Unable to open conversation.");
        returnToRoomSocialList();
        return;
      }
      roomSocialFriend = data.friend;
      roomSocialFriendId = roomSocialFriend.isSavedMessages ? "saved" : roomSocialFriend.friendId;
      roomSocialMessages = Array.isArray(data.messages) ? data.messages : [];
      dmMessagesCache.set(roomSocialFriendId, {
        friend: data.friend,
        messages: mergeDmMessagesChronological(dmMessagesCache.get(roomSocialFriendId)?.messages, roomSocialMessages),
        hasMore: Boolean(data.hasMore),
        oldestAt: data.oldestAt || roomSocialMessages[0]?.createdAt || null,
        loadingOlder: false,
      });
      if (roomSocialFriend.isSavedMessages && dmSavedConversation) {
        dmSavedConversation.unreadCount = 0;
      } else {
        const match = dmConversations.find((c) => c.friendId === roomSocialFriend.friendId);
        if (match) match.unreadCount = 0;
      }
      renderDmAvatarWrap(roomSocialChatAvatarWrap, roomSocialFriend);
      if (roomSocialChatName) roomSocialChatName.textContent = getDmDisplayName(roomSocialFriend);
      markDmNotificationsRead({ senderId: roomSocialFriend.friendId });
      renderDmConversationList();
      renderRoomSocialMessages();
      roomSocialMessageInput?.focus();
    } catch (_) {
      if (seq === roomSocialLoadSeq) {
        showGlobalToast("Could not load messages.");
      }
    }
  }

  async function openRoomSocialPopup() {
    if (!roomSocialPopup || !currentUser || !activeRoomCode) return;
    roomSocialPopup.hidden = false;
    returnToRoomSocialList();
    await loadDmConversations();
  }

  async function openRoomSocialToFriend(rawFriendId) {
    if (!roomSocialPopup || !currentUser || !activeRoomCode || !rawFriendId) return;
    roomSocialPopup.hidden = false;
    const convsPromise = loadDmConversations();
    await openRoomSocialChat(rawFriendId);
    await convsPromise;
  }

  function toggleRoomSocialPopup() {
    if (!roomSocialPopup) return;
    if (roomSocialPopup.hidden) {
      openRoomSocialPopup();
    } else {
      closeRoomSocialPopup();
    }
  }

  function expandRoomSocialToFullPage() {
    const targetPath = roomSocialFriend ? getDmRoutePath(roomSocialFriend) : "/social";
    closeRoomSocialPopup();
    navigateTo(targetPath);
  }

  roomSocialCloseBtn?.addEventListener("click", closeRoomSocialPopup);
  roomSocialChatCloseBtn?.addEventListener("click", closeRoomSocialPopup);
  roomSocialBackBtn?.addEventListener("click", returnToRoomSocialList);
  roomSocialExpandBtn?.addEventListener("click", expandRoomSocialToFullPage);
  roomSocialChatExpandBtn?.addEventListener("click", expandRoomSocialToFullPage);

  roomSocialComposerForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = roomSocialMessageInput?.value.trim() || "";
    if (!text || !roomSocialFriendId) return;
    sendDmMessage({ text, targetReceiverId: roomSocialFriendId });
    if (roomSocialMessageInput) roomSocialMessageInput.value = "";
  });

  roomSocialMessageInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (typeof roomSocialComposerForm?.requestSubmit === "function") {
        roomSocialComposerForm.requestSubmit();
      } else {
        roomSocialComposerForm?.dispatchEvent(
          typeof Event === "function"
            ? new Event("submit", { cancelable: true })
            : { type: "submit", preventDefault: () => {} }
        );
      }
    }
  });

  function renderDmHeader() {
    if (!dmActiveFriend) return;
    renderDmAvatarWrap(dmHeaderAvatarWrap, dmActiveFriend);
    if (dmHeaderName) dmHeaderName.textContent = getDmDisplayName(dmActiveFriend);
    const isSaved = Boolean(dmActiveFriend.isSavedMessages);
    if (dmHeaderStatus && dmHeaderStatusLabel) {
      if (isSaved) {
        dmHeaderStatus.hidden = true;
      } else if (dmTypingUserId && dmTypingUserId === dmActiveFriend.friendId) {
        dmHeaderStatus.hidden = false;
        dmHeaderStatus.className = "dm-status-line dm-header-status is-typing";
        dmHeaderStatusLabel.textContent = "Typing...";
      } else {
        const key = getDisplayPresenceForUser(dmActiveFriend, { isSelf: false });
        const meta = PRESENCE_META[key] || PRESENCE_META.offline;
        dmHeaderStatus.hidden = false;
        dmHeaderStatus.className = `dm-status-line dm-header-status ${meta.dotClass}`;
        dmHeaderStatusLabel.textContent = meta.label;
      }
    }
    if (dmVoiceCallBtn) dmVoiceCallBtn.hidden = isSaved;
    if (dmMenuVideoBtn) dmMenuVideoBtn.hidden = isSaved;
    if (dmMenuInviteBtn) dmMenuInviteBtn.hidden = isSaved;
    if (dmMenuBlockBtn) dmMenuBlockBtn.hidden = isSaved;
  }

  function clearDmReplyTarget() {
    dmReplyingTo = null;
    dmEditingMessage = null;
    if (dmReplyPreviewBar) dmReplyPreviewBar.hidden = true;
  }

  function setDmReplyTarget(msg) {
    if (!msg) return;
    dmEditingMessage = null;
    const isMine = currentUser && msg.senderId === currentUser.userId;
    const authorName = isMine
      ? currentUser.fullName || "You"
      : getDmDisplayName(dmActiveFriend);
    const snippet = msg.text || (msg.mediaUrl ? "Media attachment" : "Message");
    dmReplyingTo = {
      messageId: String(msg._id || ""),
      senderName: authorName,
      text: snippet.slice(0, 240),
    };
    if (dmReplyPreviewAuthor) {
      dmReplyPreviewAuthor.textContent = `Replying to ${isMine ? "you" : authorName}`;
    }
    if (dmReplyPreviewSnippet) {
      dmReplyPreviewSnippet.textContent = dmReplyingTo.text;
    }
    if (dmReplyPreviewBar) dmReplyPreviewBar.hidden = false;
    dmMessageInput?.focus();
  }

  function startDmEditMessage(msg) {
    if (!msg?._id || !currentUser || msg.senderId !== currentUser.userId) return;
    closeDmMessageMenus();
    dmReplyingTo = null;
    dmEditingMessage = msg;
    if (dmReplyPreviewAuthor) dmReplyPreviewAuthor.textContent = "Editing message";
    if (dmReplyPreviewSnippet) dmReplyPreviewSnippet.textContent = msg.text || "";
    if (dmReplyPreviewBar) dmReplyPreviewBar.hidden = false;
    if (dmMessageInput) {
      dmMessageInput.value = msg.text || "";
      dmMessageInput.focus();
    }
  }

  function isDmAnyEmojiOnly(msg) {
    if (!msg || msg.mediaUrl || (msg.replyTo && (msg.replyTo.text || msg.replyTo.senderName))) {
      return false;
    }
    const clean = String(msg.text || "").trim();
    if (!clean) return false;
    const compact = clean.replace(/\s+/g, "");
    if (!compact || /[A-Za-z0-9]/.test(compact)) return false;
    let segments;
    if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
      segments = Array.from(
        new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(compact),
        (s) => s.segment
      );
    } else {
      segments = Array.from(compact);
    }
    if (segments.length < 1) return false;
    return segments.every((seg) => /\p{Extended_Pictographic}/u.test(seg));
  }

  function isDmEmojiOnly(msg) {
    if (!chatSettings.largeEmojiOnly) return false;
    if (!msg || msg.mediaUrl || (msg.replyTo && (msg.replyTo.text || msg.replyTo.senderName))) {
      return false;
    }
    const clean = String(msg.text || "").trim();
    if (!clean) return false;
    const compact = clean.replace(/\s+/g, "");
    if (!compact || /[A-Za-z0-9]/.test(compact)) return false;
    let segments;
    if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
      segments = Array.from(
        new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(compact),
        (s) => s.segment
      );
    } else {
      segments = Array.from(compact);
    }
    if (segments.length < 1 || segments.length > 3) return false;
    return segments.every((seg) => /\p{Extended_Pictographic}/u.test(seg));
  }

  function refreshRenderedDmEmojiBubbles() {
    dmMessages.forEach((m) => {
      const row = dmMessagesContainer?.querySelector(`[data-dm-id="${m._id}"]`);
      const bubble = row?.querySelector(".dm-bubble");
      if (bubble) bubble.classList.toggle("is-emoji-only", isDmEmojiOnly(m));
    });
    roomSocialMessages.forEach((m) => {
      const row = roomSocialMessagesEl?.querySelector(`[data-room-dm-id="${m._id}"]`);
      const bubble = row?.querySelector(".room-social-bubble");
      if (bubble) bubble.classList.toggle("is-emoji-only", isDmEmojiOnly(m));
    });
  }

  function renderDmMessageReactions(msg, container) {
    if (!container) return;
    container.innerHTML = "";
    const list = Array.isArray(msg?.reactions) ? msg.reactions.filter((r) => r?.userIds?.length > 0) : [];
    container.hidden = list.length === 0;
    list.forEach((r) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isMineReacted = Boolean(currentUser?.userId && r.userIds.includes(currentUser.userId));
      btn.className = `dm-reaction-pill ${isMineReacted ? "is-mine" : ""}`;
      btn.textContent = `${r.emoji} ${r.userIds.length}`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        emitDmReact(msg._id, r.emoji);
      });
      container.appendChild(btn);
    });
  }

  function emitDmReact(messageId, emoji) {
    if (!messageId || !emoji || !currentUser?.userId) return;
    socket.emit("dm-react", { messageId, emoji, userId: currentUser.userId }, (ack) => {
      if (!ack?.ok) {
        if (ack?.error) showGlobalToast(ack.error);
        return;
      }
      const target = dmMessages.find((m) => m._id === messageId);
      if (target) {
        target.reactions = ack.reactions || [];
        const row = dmMessagesContainer?.querySelector(`[data-dm-id="${messageId}"]`);
        const wrap = row?.querySelector(".dm-msg-reactions");
        if (wrap) renderDmMessageReactions(target, wrap);
      }
    });
  }

  function emitDmDelete(msg) {
    if (!msg?._id || !currentUser?.userId || msg.senderId !== currentUser.userId) return;
    closeDmMessageMenus();
    socket.emit("dm-delete", { messageId: msg._id, userId: currentUser.userId }, (ack) => {
      if (!ack?.ok) {
        showGlobalToast(ack?.error || "Could not delete message.");
        return;
      }
      removeDmMessageLocally(msg._id);
    });
  }

  function removeDmMessageLocally(messageId, nextLastMsg) {
    if (!messageId) return;
    dmMessages = dmMessages.filter((m) => m._id !== messageId);
    renderedDmIds.delete(messageId);
    const row = dmMessagesContainer?.querySelector(`[data-dm-id="${messageId}"]`);
    if (row && dmMessagesContainer?.children) {
      const idx = dmMessagesContainer.children.indexOf?.(row) ?? -1;
      if (row.remove) row.remove();
      else if (idx >= 0) dmMessagesContainer.children.splice(idx, 1);
    }
    if (nextLastMsg !== undefined && activeDmFriendId) {
      if (activeDmFriendId === "saved" && dmSavedConversation) {
        dmSavedConversation.lastMessage = nextLastMsg;
      } else {
        const conv = dmConversations.find((c) => c.friendId === activeDmFriendId);
        if (conv) conv.lastMessage = nextLastMsg;
      }
      renderDmConversationList();
    }
    if (activeDmFriendId && dmMessagesCache.has(activeDmFriendId)) {
      const cached = dmMessagesCache.get(activeDmFriendId);
      cached.messages = cached.messages.filter((m) => m._id !== messageId);
    }
    if (socialUserInfoModal && !socialUserInfoModal.hidden) {
      renderSocialUserInfoMediaAndLinks();
    }
  }

  function closeDmMessageMenus() {
    if (!dmMessagesContainer) return;
    dmMessagesContainer.querySelectorAll(".dm-msg-more-menu").forEach((m) => {
      m.hidden = true;
    });
    dmMessagesContainer.querySelectorAll(".dm-msg-row.is-menu-open").forEach((r) => {
      r.classList.remove("is-menu-open");
    });
  }

  function renderDmMessageText(container, text) {
    if (!text) return;
    const textEl = document.createElement("div");
    textEl.className = "dm-msg-text";
    textEl.textContent = text;
    container.appendChild(textEl);

    const inviteMatch = text.match(/\/room\/(\d{6})\b/);
    if (inviteMatch) {
      const roomCode = inviteMatch[1];
      const inviteBtn = document.createElement("button");
      inviteBtn.type = "button";
      inviteBtn.className = "dm-room-invite-btn";
      inviteBtn.textContent = `Join watch room #${roomCode}`;
      inviteBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        navigateTo(`/room/${roomCode}`);
      });
      container.appendChild(inviteBtn);
    }
  }

  function getDmDateLabel(ts) {
    const d = ts ? new Date(ts) : new Date();
    if (Number.isNaN(d.getTime())) return "Today";
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return "Today";
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
    return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
  }

  function appendDmMessage(msg, scroll = true) {
    if (!dmMessagesContainer || !msg) return;
    if (msg._id) {
      if (renderedDmIds.has(msg._id)) return;
      renderedDmIds.add(msg._id);
    }

    const msgDateKey = msg.createdAt ? new Date(msg.createdAt).toDateString() : new Date().toDateString();
    if (msgDateKey !== dmLastRenderedDateKey) {
      dmLastRenderedDateKey = msgDateKey;
      const divider = document.createElement("div");
      divider.className = "dm-date-divider";
      divider.textContent = getDmDateLabel(msg.createdAt);
      dmMessagesContainer.appendChild(divider);
    }

    const isMine = Boolean(currentUser && msg.senderId === currentUser.userId);
    const emojiOnly = isDmEmojiOnly(msg);

    const row = document.createElement("div");
    row.className = `dm-msg-row ${isMine ? "mine" : "theirs"}`;
    if (msg._id) row.dataset.dmId = msg._id;

    const actionsToolbar = document.createElement("div");
    actionsToolbar.className = "dm-msg-actions";

    DM_QUICK_REACTIONS.forEach((emoji) => {
      const rBtn = document.createElement("button");
      rBtn.type = "button";
      rBtn.className = "dm-react-quick-btn";
      rBtn.title = `React with ${emoji}`;
      rBtn.textContent = emoji;
      rBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        emitDmReact(msg._id, emoji);
      });
      actionsToolbar.appendChild(rBtn);
    });

    const replyBtn = document.createElement("button");
    replyBtn.type = "button";
    replyBtn.className = "dm-msg-action-btn dm-reply-btn";
    replyBtn.title = "Reply";
    replyBtn.setAttribute("aria-label", "Reply");
    replyBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>';
    replyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeDmMessageMenus();
      setDmReplyTarget(msg);
    });
    actionsToolbar.appendChild(replyBtn);

    const forwardBtn = document.createElement("button");
    forwardBtn.type = "button";
    forwardBtn.className = "dm-msg-action-btn dm-forward-btn";
    forwardBtn.title = "Forward";
    forwardBtn.setAttribute("aria-label", "Forward");
    forwardBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 17 20 12 15 7"></polyline><path d="M4 18v-2a4 4 0 0 1 4-4h12"></path></svg>';
    forwardBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeDmMessageMenus();
      openDmForwardModal(msg);
    });
    actionsToolbar.appendChild(forwardBtn);

    const moreAnchor = document.createElement("div");
    moreAnchor.className = "dm-msg-more-anchor";

    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "dm-msg-action-btn dm-msg-more-btn";
    moreBtn.title = "More";
    moreBtn.setAttribute("aria-label", "More message actions");
    moreBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"></circle><circle cx="12" cy="12" r="2"></circle><circle cx="12" cy="19" r="2"></circle></svg>';

    const moreMenu = document.createElement("div");
    moreMenu.className = "dm-msg-more-menu";
    moreMenu.hidden = true;
    moreMenu.setAttribute("role", "menu");

    if (isMine) {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "dm-msg-more-item dm-msg-edit-btn";
      editBtn.textContent = "Edit message";
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        startDmEditMessage(msg);
      });
      moreMenu.appendChild(editBtn);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "dm-msg-more-item is-danger dm-msg-delete-btn";
      delBtn.textContent = "Delete message";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        emitDmDelete(msg);
      });
      moreMenu.appendChild(delBtn);
    } else {
      if (msg.text) {
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "dm-msg-more-item dm-msg-copy-btn";
        copyBtn.textContent = "Copy";
        copyBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          closeDmMessageMenus();
          const copied = await copyTextToClipboard(msg.text);
          showGlobalToast(copied ? "Message copied." : msg.text);
        });
        moreMenu.appendChild(copyBtn);
      }
      const fwdMenuBtn = document.createElement("button");
      fwdMenuBtn.type = "button";
      fwdMenuBtn.className = "dm-msg-more-item dm-msg-fwd-menu-btn";
      fwdMenuBtn.textContent = "Forward";
      fwdMenuBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeDmMessageMenus();
        openDmForwardModal(msg);
      });
      moreMenu.appendChild(fwdMenuBtn);
    }

    moreBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = Boolean(moreMenu.hidden);
      closeDmMessageMenus();
      moreMenu.hidden = !willOpen;
      row.classList.toggle("is-menu-open", willOpen);
    });

    moreAnchor.appendChild(moreBtn);
    moreAnchor.appendChild(moreMenu);
    actionsToolbar.appendChild(moreAnchor);

    const safeMedia = sanitizeDmMediaSrc(msg.mediaUrl);
    const mediaOnly = Boolean(
      safeMedia &&
      !String(msg.text || "").trim() &&
      !(msg.replyTo && (msg.replyTo.text || msg.replyTo.senderName))
    );
    const anyEmojiOnly = isDmAnyEmojiOnly(msg);

    const bubble = document.createElement("div");
    bubble.className = `dm-bubble ${isMine ? "mine" : "theirs"}${emojiOnly ? " is-emoji-only" : ""}${anyEmojiOnly ? " is-emoji-plain" : ""}${mediaOnly ? " is-media-only" : ""}`;

    if (msg.replyTo && (msg.replyTo.text || msg.replyTo.senderName)) {
      const qBox = document.createElement("div");
      qBox.className = "dm-quoted-box";
      const qAuthor = document.createElement("div");
      qAuthor.className = "dm-quoted-author";
      qAuthor.textContent = msg.replyTo.senderName || "Message";
      const qText = document.createElement("div");
      qText.className = "dm-quoted-text";
      qText.textContent = msg.replyTo.text || "";
      qBox.appendChild(qAuthor);
      qBox.appendChild(qText);
      if (msg.replyTo.messageId) {
        qBox.addEventListener("click", (e) => {
          e.stopPropagation();
          const targetRow = dmMessagesContainer.querySelector(
            `[data-dm-id="${CSS.escape ? CSS.escape(msg.replyTo.messageId) : msg.replyTo.messageId}"]`
          );
          targetRow?.scrollIntoView({ behavior: "smooth", block: "center" });
        });
      }
      bubble.appendChild(qBox);
    }

    if (safeMedia) {
      const img = document.createElement("img");
      img.className = "dm-msg-media";
      img.src = safeMedia;
      img.alt = "Attachment";
      img.loading = "lazy";
      img.addEventListener("click", (e) => {
        e.stopPropagation();
        openSuiMediaLightbox(safeMedia);
      });
      bubble.appendChild(img);
    }

    if (msg.text) {
      renderDmMessageText(bubble, msg.text);
    }

    const footer = document.createElement("div");
    footer.className = "dm-bubble-footer";

    if (msg.editedAt) {
      const editedSpan = document.createElement("span");
      editedSpan.className = "dm-msg-edited";
      editedSpan.textContent = "edited";
      footer.appendChild(editedSpan);
    }

    const timeSpan = document.createElement("span");
    timeSpan.className = "dm-msg-time";
    timeSpan.textContent = formatTimestamp(msg.createdAt);
    footer.appendChild(timeSpan);

    bubble.appendChild(footer);

    const bodyWrap = document.createElement("div");
    bodyWrap.className = "dm-msg-body-wrap";

    if (isMine) {
      bodyWrap.appendChild(actionsToolbar);
      bodyWrap.appendChild(bubble);
    } else {
      bodyWrap.appendChild(bubble);
      bodyWrap.appendChild(actionsToolbar);
    }

    const reactionsWrap = document.createElement("div");
    reactionsWrap.className = "dm-msg-reactions";
    renderDmMessageReactions(msg, reactionsWrap);

    const swipeIcon = document.createElement("span");
    swipeIcon.className = "dm-swipe-reply-icon";
    swipeIcon.setAttribute("aria-hidden", "true");
    swipeIcon.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>';

    row.appendChild(bodyWrap);
    row.appendChild(reactionsWrap);
    row.appendChild(swipeIcon);

    dmMessagesContainer.appendChild(row);
    if (scroll) {
      dmMessagesContainer.scrollTop = dmMessagesContainer.scrollHeight;
    }
    return row;
  }

  function renderDmMessages() {
    if (!dmMessagesContainer) return;
    dmMessagesContainer.innerHTML = "";
    renderedDmIds.clear();
    dmLastRenderedDateKey = "";
    dmMessages.forEach((m) => appendDmMessage(m, false));
    dmMessagesContainer.scrollTop = dmMessagesContainer.scrollHeight;
    runDmInChatSearch();
  }

  async function loadDmConversations() {
    if (!currentUser?.userId) return;
    try {
      const res = await fetch(
        `/api/dm/conversations?userId=${encodeURIComponent(currentUser.userId)}`,
        { credentials: "include", headers: { "x-user-id": currentUser.userId } }
      );
      if (!res.ok) return;
      const data = await res.json();
      dmSavedConversation = data.savedMessages || null;
      dmConversations = Array.isArray(data.conversations) ? data.conversations : [];
      if (dmActiveFriend) {
        const updated =
          dmActiveFriend.isSavedMessages
            ? dmSavedConversation
            : dmConversations.find((c) => c.friendId === dmActiveFriend.friendId);
        if (updated) {
          dmActiveFriend = { ...dmActiveFriend, ...updated };
          renderDmHeader();
        }
      }
      renderDmConversationList();
    } catch (_) {}
  }

  async function loadOlderDmMessagesIfNeeded() {
    if (!currentUser?.userId || !activeDmFriendId || !dmMessagesContainer) return;
    if (dmMessagesContainer.scrollTop > 60) return;
    const cacheKey = getDmCacheKey(activeDmFriendId);
    const cached = dmMessagesCache.get(cacheKey);
    if (!cached || !cached.hasMore || cached.loadingOlder || !cached.oldestAt) return;

    const seq = dmLoadSeq;
    cached.loadingOlder = true;
    const prevScrollHeight = dmMessagesContainer.scrollHeight;
    const prevScrollTop = dmMessagesContainer.scrollTop;

    try {
      const res = await fetch(
        `/api/dm/${encodeURIComponent(cacheKey)}?userId=${encodeURIComponent(currentUser.userId)}&limit=${DM_PAGE_SIZE}&before=${encodeURIComponent(cached.oldestAt)}`,
        { credentials: "include", headers: { "x-user-id": currentUser.userId } }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || seq !== dmLoadSeq || getDmCacheKey(activeDmFriendId) !== cacheKey) return;
      const older = Array.isArray(data.messages) ? data.messages : [];
      cached.hasMore = Boolean(data.hasMore);
      if (older.length > 0) {
        cached.messages = mergeDmMessagesChronological(older, cached.messages);
        cached.oldestAt = data.oldestAt || cached.messages[0]?.createdAt || cached.oldestAt;
        dmMessages = cached.messages.slice();
        dmMessagesContainer.innerHTML = "";
        renderedDmIds.clear();
        dmLastRenderedDateKey = "";
        dmMessages.forEach((m) => appendDmMessage(m, false));
        const nextScrollHeight = dmMessagesContainer.scrollHeight;
        dmMessagesContainer.scrollTop = Math.max(0, nextScrollHeight - prevScrollHeight + prevScrollTop);
      }
    } catch (_) {} finally {
      cached.loadingOlder = false;
    }
  }

  dmMessagesContainer?.addEventListener("scroll", () => {
    if (dmMessagesContainer.scrollTop <= 60) {
      loadOlderDmMessagesIfNeeded();
    }
  }, { passive: true });

  async function selectDmConversation(rawFriendId, { shouldAbort } = {}) {
    if (!currentUser?.userId || !rawFriendId) return;
    const seq = ++dmLoadSeq;
    try { dmMainFetchController?.abort(); } catch (_) {}
    dmMainFetchController = typeof AbortController === "function" ? new AbortController() : null;
    const fetchSignal = dmMainFetchController?.signal;

    const resolved = resolveDmConversationTarget(rawFriendId);
    const lookupParam = resolved
      ? resolved.isSavedMessages
        ? "saved"
        : resolved.friendId
      : String(rawFriendId || "").trim().replace(/^@+/, "");

    const cacheKey = getDmCacheKey(lookupParam);
    activeDmFriendId = cacheKey;
    sectionSocial?.classList.add("dm-chat-open");
    updateMobileBottomNav();
    if (dmEmptyState) dmEmptyState.hidden = true;
    if (dmChatActive) dmChatActive.hidden = false;
    clearDmReplyTarget();
    closeDmPopovers();
    closeDmHeaderMoreMenu();
    closeSocialUserInfoModal();
    applyDmChatWallpaper(lookupParam);

    const cachedEntry = dmMessagesCache.get(cacheKey);
    const hasCached = Boolean(cachedEntry && Array.isArray(cachedEntry.messages));
    if (hasCached) {
      dmActiveFriend = cachedEntry.friend || resolved || dmActiveFriend;
      dmMessages = cachedEntry.messages.slice();
      renderDmHeader();
      renderDmConversationList();
      renderDmMessages();
      dmMessageInput?.focus();
    } else {
      if (resolved) {
        dmActiveFriend = resolved;
        renderDmHeader();
      }
      dmMessages = [];
      renderedDmIds.clear();
      dmLastRenderedDateKey = "";
      if (dmMessagesContainer) {
        dmMessagesContainer.innerHTML = '<div class="dm-conv-empty-hint" style="margin:auto;text-align:center;">Loading messages...</div>';
      }
      renderDmConversationList();
    }

    try {
      const res = await fetch(
        `/api/dm/${encodeURIComponent(lookupParam)}?userId=${encodeURIComponent(currentUser.userId)}&limit=${DM_PAGE_SIZE}`,
        {
          credentials: "include",
          headers: { "x-user-id": currentUser.userId },
          signal: fetchSignal,
        }
      );
      if (seq !== dmLoadSeq || shouldAbort?.()) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.friend) {
        if (!hasCached) {
          showGlobalToast(data.error || "Unable to open conversation.");
          activeDmFriendId = null;
          dmActiveFriend = null;
          sectionSocial?.classList.remove("dm-chat-open");
          updateMobileBottomNav();
          if (dmEmptyState) dmEmptyState.hidden = false;
          if (dmChatActive) dmChatActive.hidden = true;
          if (normalizeRoutePath(window.location.pathname) !== "/social") {
            window.history.replaceState({}, "", "/social");
          }
          renderDmConversationList();
        }
        return;
      }

      const freshFriend = data.friend;
      const canonicalKey = freshFriend.isSavedMessages ? "saved" : freshFriend.friendId;
      const incomingMessages = Array.isArray(data.messages) ? data.messages : [];
      const prevEntry = dmMessagesCache.get(canonicalKey);
      const mergedMessages =
        prevEntry && prevEntry.hasMore && prevEntry.messages.length > incomingMessages.length
          ? mergeDmMessagesChronological(prevEntry.messages, incomingMessages)
          : incomingMessages;
      const nextHasMore =
        prevEntry && prevEntry.hasMore && prevEntry.messages.length > incomingMessages.length
          ? prevEntry.hasMore
          : Boolean(data.hasMore);

      dmMessagesCache.set(canonicalKey, {
        friend: freshFriend,
        messages: mergedMessages,
        hasMore: nextHasMore,
        oldestAt: mergedMessages[0]?.createdAt || data.oldestAt || null,
        loadingOlder: false,
      });

      const listChanged = !hasCached || !areDmMessageListsEqual(dmMessages, mergedMessages);
      dmActiveFriend = freshFriend;
      activeDmFriendId = canonicalKey;
      dmMessages = mergedMessages.slice();
      markDmNotificationsRead({ senderId: dmActiveFriend.friendId });
      if (dmActiveFriend.isSavedMessages && dmSavedConversation) {
        dmSavedConversation.unreadCount = 0;
      } else {
        const match = dmConversations.find((c) => c.friendId === dmActiveFriend.friendId);
        if (match) match.unreadCount = 0;
      }
      const canonicalPath = getDmRoutePath(dmActiveFriend);
      const curPath = normalizeRoutePath(window.location.pathname);
      if (curPath.startsWith("/social/") && curPath !== canonicalPath) {
        window.history.replaceState({}, "", canonicalPath);
      }
      renderDmHeader();
      renderDmConversationList();
      if (listChanged) {
        renderDmMessages();
      }
      if (!hasCached) dmMessageInput?.focus();
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (seq === dmLoadSeq && !hasCached) {
        showGlobalToast("Could not load messages.");
      }
    }
  }

  async function openSocialView(targetFriendId = null, { shouldAbort } = {}) {
    if (targetFriendId) {
      const convsPromise = loadDmConversations();
      const resolved = resolveDmConversationTarget(targetFriendId);
      await selectDmConversation(resolved ? resolved.friendId : targetFriendId, { shouldAbort });
      await convsPromise;
      return;
    }

    const hadConversations = dmConversations.length > 0 || Boolean(dmSavedConversation);
    const loadTask = async () => {
      await loadDmConversations();
      if (shouldAbort?.()) return;
      activeDmFriendId = null;
      dmActiveFriend = null;
      dmMessages = [];
      renderedDmIds.clear();
      clearDmReplyTarget();
      closeDmPopovers();
      closeDmHeaderMoreMenu();
      closeDmForwardModal();
      closeDmWallpaperModal();
      closeDmActionConfirmModal();
      closeSocialUserInfoModal();
      applyDmChatWallpaper(null);
      sectionSocial?.classList.remove("dm-chat-open");
      updateMobileBottomNav();
      if (dmEmptyState) dmEmptyState.hidden = false;
      if (dmChatActive) dmChatActive.hidden = true;
      renderDmConversationList();
    };
    if (hadConversations) {
      await loadTask();
    } else {
      await withAppLoader("LOADING CONVERSATIONS...", loadTask);
    }
  }

  function resetSocialState() {
    endDmVoiceCall(false);
    hideIncomingDmCallBanner();
    closeDmHeaderMoreMenu();
    closeDmForwardModal();
    closeDmWallpaperModal();
    closeDmActionConfirmModal();
    closeSocialUserInfoModal();
    applyDmChatWallpaper(null);
    activeSocialView = false;
    activeDmFriendId = null;
    dmSavedConversation = null;
    dmConversations = [];
    dmGlobalUserResults = [];
    dmLastUserSearchQuery = "";
    dmUserSearchSeq++;
    try { dmMainFetchController?.abort(); } catch (_) {}
    try { dmRoomFetchController?.abort(); } catch (_) {}
    dmMessagesCache.clear();
    clearTimeout(dmUserSearchTimer);
    if (dmSearchInput) dmSearchInput.value = "";
    dmActiveFriend = null;
    dmMessages = [];
    renderedDmIds.clear();
    clearDmReplyTarget();
    closeDmPopovers();
    if (dmMessagesContainer) dmMessagesContainer.innerHTML = "";
    if (dmConversationList) dmConversationList.innerHTML = "";
    if (sectionSocial) {
      sectionSocial.style.display = "none";
      sectionSocial.classList.remove("dm-chat-open");
    }
    updateMobileBottomNav();
  }

  function updateDmConversationSummary(msg) {
    if (!currentUser || !msg) return;
    const isSaved = msg.senderId === currentUser.userId && msg.receiverId === currentUser.userId;
    if (isSaved) {
      if (dmSavedConversation) {
        dmSavedConversation.lastMessage = msg;
      }
      renderDmConversationList();
      return;
    }

    const otherId = msg.senderId === currentUser.userId ? msg.receiverId : msg.senderId;
    const conv = dmConversations.find((c) => c.friendId === otherId);
    if (conv) {
      conv.lastMessage = msg;
      if (
        msg.senderId !== currentUser.userId &&
        !isViewingDmConversation(otherId) &&
        !isViewingRoomSocialFriend(otherId)
      ) {
        conv.unreadCount = (conv.unreadCount || 0) + 1;
      }
      dmConversations.sort((a, b) => {
        const timeA = a.lastMessage?.createdAt ? new Date(a.lastMessage.createdAt).getTime() : 0;
        const timeB = b.lastMessage?.createdAt ? new Date(b.lastMessage.createdAt).getTime() : 0;
        if (timeA !== timeB) return timeB - timeA;
        return (a.fullName || "").localeCompare(b.fullName || "");
      });
      renderDmConversationList();
    } else if (activeSocialView || (roomSocialPopup && !roomSocialPopup.hidden)) {
      loadDmConversations();
    }
  }

  function sendDmMessage({ text = "", mediaUrl = "", targetReceiverId = null } = {}) {
    if (!currentUser?.userId) return;
    const recipient = targetReceiverId || activeDmFriendId;
    if (!recipient) return;
    const cleanText = String(text || "").trim();
    const cleanMedia = String(mediaUrl || "").trim();
    if (!cleanText && !cleanMedia) return;

    const receiverId = recipient === "saved" ? currentUser.userId : recipient;
    const replyPayload = !targetReceiverId && dmReplyingTo ? { ...dmReplyingTo } : undefined;
    if (!targetReceiverId) clearDmReplyTarget();

    socket.emit(
      "send-dm",
      {
        senderId: currentUser.userId,
        receiverId,
        text: cleanText,
        replyTo: replyPayload,
        mediaUrl: cleanMedia,
      },
      (ack) => {
        if (!ack?.ok) {
          showGlobalToast(ack?.error || "Could not send message.");
          return;
        }
        if (ack.message) {
          const isSaved =
            ack.message.senderId === currentUser.userId &&
            ack.message.receiverId === currentUser.userId;
          const otherId = isSaved
            ? "saved"
            : ack.message.senderId === currentUser.userId
            ? ack.message.receiverId
            : ack.message.senderId;
          updateDmConversationSummary(ack.message);
          if (isViewingDmConversation(otherId) && !renderedDmIds.has(ack.message._id)) {
            dmMessages.push(ack.message);
            const appendedRow = appendDmMessage(ack.message, true);
            maybeTriggerDmEmojiBurst(ack.message.text, appendedRow);
          }
          if (isViewingRoomSocialFriend(otherId) && !roomSocialRenderedIds.has(ack.message._id)) {
            roomSocialMessages.push(ack.message);
            appendRoomSocialMessage(ack.message, true);
          }
        }
      }
    );
  }

  function closeDmPopovers() {
    if (dmAttachPopover) dmAttachPopover.hidden = true;
    if (dmEmojiPopover) dmEmojiPopover.hidden = true;
  }

  function closeDmHeaderMoreMenu() {
    if (dmHeaderMoreMenu) dmHeaderMoreMenu.hidden = true;
    dmHeaderMoreBtn?.setAttribute("aria-expanded", "false");
  }

  function getDmWallpaperKey(friendId) {
    if (!friendId) return "default";
    return String(friendId);
  }

  function getSavedWallpaperEntry(friendId) {
    const map = loadStoredJson(DM_WALLPAPERS_STORAGE_KEY, {});
    if (map && typeof map === "object") {
      const explicit = map[getDmWallpaperKey(friendId)] || map.global;
      if (explicit) return explicit;
    }
    return chatSettings.defaultWallpaper || DEFAULT_CHAT_SETTINGS.defaultWallpaper;
  }

  function applyDmChatWallpaper(friendId) {
    if (!dmChatPane) return;
    const entry = friendId
      ? getSavedWallpaperEntry(friendId)
      : chatSettings.defaultWallpaper || DEFAULT_CHAT_SETTINGS.defaultWallpaper;
    let cssValue = "";
    if (entry?.type === "preset") {
      cssValue = DM_WALLPAPER_PRESET_CSS[entry.value] || "";
    } else if (entry?.type === "url" && entry.value) {
      const safe = sanitizeDmMediaSrc(entry.value);
      if (safe) {
        cssValue = `linear-gradient(rgba(10, 14, 30, 0.55), rgba(10, 14, 30, 0.55)), url("${safe.replace(/"/g, "")}")`;
      }
    }
    if (cssValue) {
      dmChatPane.style.setProperty("--dm-wallpaper", cssValue);
    } else {
      dmChatPane.style.removeProperty("--dm-wallpaper");
    }
  }

  function saveDmChatWallpaper(entry) {
    const key = getDmWallpaperKey(activeDmFriendId);
    const map = loadStoredJson(DM_WALLPAPERS_STORAGE_KEY, {});
    const safeMap = map && typeof map === "object" && !Array.isArray(map) ? map : {};
    if (!entry || (entry.type === "preset" && entry.value === "default")) {
      delete safeMap[key];
    } else {
      safeMap[key] = entry;
    }
    saveStoredJson(DM_WALLPAPERS_STORAGE_KEY, safeMap);
    applyDmChatWallpaper(activeDmFriendId);
  }

  function openDmWallpaperModal() {
    if (!dmWallpaperModal) return;
    const current = getSavedWallpaperEntry(activeDmFriendId);
    dmWallpaperPresets?.querySelectorAll(".dm-wallpaper-swatch").forEach((sw) => {
      sw.classList.toggle("is-active", current.type === "preset" && sw.dataset.wallpaper === current.value);
    });
    if (dmWallpaperUrlInput) {
      dmWallpaperUrlInput.value = current.type === "url" && !current.value.startsWith("data:") ? current.value : "";
    }
    dmWallpaperModal.hidden = false;
    dmWallpaperModal.setAttribute("aria-hidden", "false");
  }

  function closeDmWallpaperModal() {
    if (!dmWallpaperModal) return;
    dmWallpaperModal.hidden = true;
    dmWallpaperModal.setAttribute("aria-hidden", "true");
  }

  function renderDmForwardList() {
    if (!dmForwardList) return;
    dmForwardList.innerHTML = "";
    const q = (dmForwardSearchInput?.value || "").trim().toLowerCase();
    const candidates = [];
    if (dmSavedConversation) candidates.push(dmSavedConversation);
    candidates.push(...dmConversations);

    const filtered = q
      ? candidates.filter((c) => {
          const name = getDmDisplayName(c).toLowerCase();
          const uname = (c.username || "").toLowerCase();
          return name.includes(q) || uname.includes(q);
        })
      : candidates;

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "dm-conv-empty-hint";
      empty.textContent = "No matching friends.";
      dmForwardList.appendChild(empty);
      return;
    }

    filtered.forEach((conv) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "dm-forward-item";

      const av = document.createElement("div");
      av.className = "dm-avatar-wrap dm-forward-avatar";
      renderDmAvatarWrap(av, conv);

      const label = document.createElement("span");
      label.className = "dm-forward-name";
      label.textContent = getDmDisplayName(conv);

      item.appendChild(av);
      item.appendChild(label);
      item.addEventListener("click", () => {
        if (!dmForwardingMessage) return;
        sendDmMessage({
          text: dmForwardingMessage.text || "",
          mediaUrl: dmForwardingMessage.mediaUrl || "",
          targetReceiverId: conv.friendId,
        });
        closeDmForwardModal();
        showGlobalToast(`Forwarded to ${getDmDisplayName(conv)}.`);
      });
      dmForwardList.appendChild(item);
    });
  }

  function openDmForwardModal(msg) {
    if (!dmForwardModal || !msg) return;
    dmForwardingMessage = msg;
    if (dmForwardSearchInput) dmForwardSearchInput.value = "";
    renderDmForwardList();
    dmForwardModal.hidden = false;
    dmForwardModal.setAttribute("aria-hidden", "false");
    dmForwardSearchInput?.focus();
  }

  function closeDmForwardModal() {
    dmForwardingMessage = null;
    if (!dmForwardModal) return;
    dmForwardModal.hidden = true;
    dmForwardModal.setAttribute("aria-hidden", "true");
  }

  function openDmActionConfirmModal({ title, body, confirmText, onConfirm }) {
    if (!dmActionConfirmModal) return;
    dmPendingConfirmAction = onConfirm || null;
    if (dmActionConfirmTitle) dmActionConfirmTitle.textContent = title || "Confirm";
    if (dmActionConfirmBody) dmActionConfirmBody.textContent = body || "Are you sure?";
    if (dmActionConfirmSubmit) dmActionConfirmSubmit.textContent = confirmText || "Confirm";
    dmActionConfirmModal.hidden = false;
    dmActionConfirmModal.setAttribute("aria-hidden", "false");
  }

  function closeDmActionConfirmModal() {
    dmPendingConfirmAction = null;
    if (!dmActionConfirmModal) return;
    dmActionConfirmModal.hidden = true;
    dmActionConfirmModal.setAttribute("aria-hidden", "true");
  }

  async function blockActiveDmFriend() {
    if (!currentUser?.userId || !dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    const targetId = dmActiveFriend.friendId;
    const res = await fetch(`/api/users/block/${encodeURIComponent(targetId)}`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "x-user-id": currentUser.userId,
      },
      body: JSON.stringify({
        userId: currentUser.userId,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || "Unable to block user.");
    }
    if (dmCallPeerId === targetId) endDmVoiceCall(false);
    if (Array.isArray(data.blockedUsers)) {
      uaBlockedUsers = data.blockedUsers;
      currentUser = {
        ...currentUser,
        friends: (currentUser.friends || []).filter((id) => id !== targetId),
        blockedUsers: data.blockedUsers.map((u) => u.id || u.userId),
      };
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      renderBlockedUsersList();
    }
    markDmNotificationsRead({ senderId: targetId, remove: true });
    dmConversations = dmConversations.filter((c) => c.friendId !== targetId);
    closeSocialUserInfoModal();
    closeDmActionConfirmModal();
    showGlobalToast("User blocked and removed from friends.");
    await navigateTo("/social", true);
  }

  async function clearActiveDmConversation() {
    if (!currentUser?.userId || !activeDmFriendId) return;
    const targetParam = activeDmFriendId;
    const res = await fetch(
      `/api/dm/${encodeURIComponent(targetParam)}?userId=${encodeURIComponent(currentUser.userId)}`,
      {
        method: "DELETE",
        credentials: "include",
        headers: { "x-user-id": currentUser.userId },
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || "Unable to clear chat.");
    }
    clearDmConversationLocally(targetParam);
    closeDmActionConfirmModal();
    showGlobalToast("Chat history deleted.");
  }

  function clearDmConversationLocally(otherId) {
    dmMessagesCache.delete(getDmCacheKey(otherId));
    if (isViewingDmConversation(otherId)) {
      dmMessages = [];
      renderedDmIds.clear();
      dmLastRenderedDateKey = "";
      if (dmMessagesContainer) dmMessagesContainer.innerHTML = "";
      if (socialUserInfoModal && !socialUserInfoModal.hidden) {
        renderSocialUserInfoMediaAndLinks();
      }
    }
    if (otherId === "saved" && dmSavedConversation) {
      dmSavedConversation.lastMessage = null;
    } else {
      const conv = dmConversations.find((c) => c.friendId === otherId);
      if (conv) {
        conv.lastMessage = null;
        conv.unreadCount = 0;
      }
    }
    renderDmConversationList();
  }

  async function loadDmGifs(query = "") {
    if (!dmGifGrid) return;
    const seq = ++dmGifLoadSeq;
    dmGifGrid.innerHTML = `<div style="grid-column:span 2;text-align:center;font-size:11px;opacity:0.7;padding:12px;">Loading GIFs...</div>`;
    try {
      const res = await fetch(`/api/gifs?q=${encodeURIComponent(query)}`, {
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => null);
      if (seq !== dmGifLoadSeq) return;
      if (!res.ok) {
        const msg = data?.error || "GIF search unavailable.";
        dmGifGrid.innerHTML = `<div style="grid-column:span 2;text-align:center;font-size:11px;opacity:0.75;padding:12px;">${escapeHtml(msg)}</div>`;
        return;
      }
      const items = (Array.isArray(data) ? data : []).filter(
        (item) => sanitizeSafeUrl(item.url) && sanitizeSafeUrl(item.preview)
      );
      if (items.length === 0) {
        dmGifGrid.innerHTML = `<div style="grid-column:span 2;text-align:center;font-size:11px;opacity:0.7;padding:12px;">No GIFs found</div>`;
        return;
      }
      dmGifGrid.innerHTML = items
        .map(
          (item) => `
          <button type="button" class="gif-thumb-btn" data-full="${escapeHtml(sanitizeSafeUrl(item.url))}">
            <img src="${escapeHtml(sanitizeSafeUrl(item.preview))}" alt="${escapeHtml(item.title)}" loading="lazy" />
          </button>`
        )
        .join("");
      dmGifGrid.querySelectorAll(".gif-thumb-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          sendDmMessage({ mediaUrl: btn.dataset.full });
          closeDmPopovers();
        });
      });
    } catch (_) {
      if (seq !== dmGifLoadSeq) return;
      dmGifGrid.innerHTML = `<div style="grid-column:span 2;text-align:center;font-size:11px;opacity:0.7;padding:12px;">Could not load GIFs</div>`;
    }
  }

  function resizeDmImageDataUrl(dataUrl, maxDim = 720) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const safeMaxDim = Number.isFinite(Number(maxDim)) && Number(maxDim) > 0 ? Number(maxDim) : 720;
          const scale = Math.min(1, safeMaxDim / Math.max(img.width || safeMaxDim, img.height || safeMaxDim));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) return resolve(dataUrl);
          ctx.drawImage(img, 0, 0, w, h);
          const webp = canvas.toDataURL("image/webp", 0.82);
          resolve(webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.82));
        } catch (_) {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  function runDmInChatSearch() {
    if (!dmMessagesContainer) return;
    const rows = Array.from(dmMessagesContainer.querySelectorAll(".dm-msg-row"));
    rows.forEach((r) => r.classList.remove("is-search-match", "is-search-current"));
    dmSearchMatches = [];
    dmSearchMatchIndex = -1;

    const q = dmInchatSearchBar && !dmInchatSearchBar.hidden
      ? (dmInchatSearchInput?.value || "").trim().toLowerCase()
      : "";
    if (!q) {
      if (dmInchatSearchCount) dmInchatSearchCount.textContent = "";
      return;
    }

    rows.forEach((row) => {
      const txt = (row.querySelector(".dm-msg-text")?.textContent || "").toLowerCase();
      if (txt.includes(q)) {
        row.classList.add("is-search-match");
        dmSearchMatches.push(row);
      }
    });

    if (dmSearchMatches.length > 0) {
      dmSearchMatchIndex = dmSearchMatches.length - 1;
      focusDmSearchMatch();
    } else if (dmInchatSearchCount) {
      dmInchatSearchCount.textContent = "0 / 0";
    }
  }

  function focusDmSearchMatch() {
    dmSearchMatches.forEach((r) => r.classList.remove("is-search-current"));
    if (dmSearchMatchIndex < 0 || dmSearchMatchIndex >= dmSearchMatches.length) return;
    const activeRow = dmSearchMatches[dmSearchMatchIndex];
    activeRow.classList.add("is-search-current");
    activeRow.scrollIntoView({ behavior: "smooth", block: "center" });
    if (dmInchatSearchCount) {
      dmInchatSearchCount.textContent = `${dmSearchMatchIndex + 1} / ${dmSearchMatches.length}`;
    }
  }

  function hideIncomingDmCallBanner() {
    dmIncomingOffer = null;
    dmPendingIce = [];
    if (dmIncomingCallBanner) dmIncomingCallBanner.hidden = true;
  }

  function formatDmCallDuration(totalSeconds) {
    const secs = Math.max(0, Math.floor(totalSeconds));
    const hrs = Math.floor(secs / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    const rem = secs % 60;
    const mm = String(mins).padStart(2, "0");
    const ss = String(rem).padStart(2, "0");
    if (hrs > 0) {
      return `${String(hrs).padStart(2, "0")}:${mm}:${ss}`;
    }
    return `${mm}:${ss}`;
  }

  function startDmCallTimer() {
    if (dmCallTimerInterval) return;
    dmCallStartedAt = Date.now();
    if (dmCallTimerEl) {
      dmCallTimerEl.textContent = "00:00";
      dmCallTimerEl.hidden = false;
    }
    dmCallTimerInterval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - dmCallStartedAt) / 1000);
      if (dmCallTimerEl) {
        dmCallTimerEl.textContent = formatDmCallDuration(elapsed);
      }
    }, 1000);
  }

  function stopDmCallTimer() {
    if (dmCallTimerInterval) {
      clearInterval(dmCallTimerInterval);
      dmCallTimerInterval = null;
    }
    dmCallStartedAt = 0;
    if (dmCallTimerEl) {
      dmCallTimerEl.textContent = "00:00";
      dmCallTimerEl.hidden = true;
    }
  }

  function updateDmCallBanner(text) {
    if (typeof text === "string") {
      dmCallStatusText = text;
    }
    if (!dmCallPeerId) {
      stopDmCallTimer();
      if (socialCallPane) socialCallPane.hidden = true;
      sectionSocial?.classList.remove("is-call-active");
      if (dmVideoStage) {
        dmVideoStage.hidden = true;
        dmVideoStage.classList.remove("is-local-only");
      }
      if (dmCallVoiceStage) dmCallVoiceStage.hidden = false;
      if (dmCallMutedBadge) dmCallMutedBadge.hidden = true;
      if (dmCallAvatarWrap) dmCallAvatarWrap.dataset.peerId = "";
      dmCallStatusText = "";
      return;
    }

    if (socialCallPane) socialCallPane.hidden = false;
    sectionSocial?.classList.add("is-call-active");

    const peerConv =
      dmCallPeerConv ||
      dmConversations.find((c) => c.friendId === dmCallPeerId) || {
        friendId: dmCallPeerId,
        fullName: dmCallPeerName || "Friend",
      };
    if (dmCallAvatarWrap && dmCallAvatarWrap.dataset.peerId !== dmCallPeerId) {
      dmCallAvatarWrap.dataset.peerId = dmCallPeerId;
      renderDmAvatarWrap(dmCallAvatarWrap, peerConv);
    }
    if (dmCallVoiceName) dmCallVoiceName.textContent = getDmDisplayName(peerConv);

    const hasLocalVideo = Boolean(dmCallCamEnabled || dmScreenStream);
    const hasVideo = Boolean(hasLocalVideo || dmCallRemoteHasVideo);
    dmCallWithVideo = hasVideo;

    if (dmCallPaneTitle) dmCallPaneTitle.textContent = hasVideo ? "Video call" : "Voice call";

    const status = dmCallStatusText || (hasVideo ? "In video call" : "In voice call");
    const isConnected = /connected/i.test(status) || Boolean(dmCallTimerInterval);
    if (dmCallBannerText) {
      dmCallBannerText.textContent = isConnected ? "Connected" : status;
      dmCallBannerText.classList.toggle("is-connected", isConnected);
    }
    if (dmCallVoiceStatus) {
      dmCallVoiceStatus.textContent = isConnected ? "Connected" : status;
    }

    if (dmVideoStage) {
      dmVideoStage.hidden = !hasVideo;
      dmVideoStage.classList.toggle("is-local-only", hasVideo && !dmCallRemoteHasVideo);
    }
    if (dmCallVoiceStage) dmCallVoiceStage.hidden = hasVideo;

    if (dmCallMutedBadge) dmCallMutedBadge.hidden = !dmCallMuted;
    if (dmCallMuteBtn) {
      dmCallMuteBtn.classList.toggle("is-muted", dmCallMuted);
      dmCallMuteBtn.classList.toggle("is-active", dmCallMuted);
      dmCallMuteBtn.setAttribute("aria-pressed", dmCallMuted ? "true" : "false");
      dmCallMuteBtn.title = dmCallMuted ? "Unmute" : "Mute";
      dmCallMuteBtn.setAttribute("aria-label", dmCallMuted ? "Unmute" : "Mute");
    }
    if (dmCallMuteIcon) {
      dmCallMuteIcon.innerHTML = dmCallMuted ? DM_MIC_OFF_SVG : DM_MIC_ON_SVG;
    }

    if (dmCallCamBtn) {
      dmCallCamBtn.classList.toggle("is-active", dmCallCamEnabled);
      dmCallCamBtn.setAttribute("aria-pressed", dmCallCamEnabled ? "true" : "false");
      dmCallCamBtn.title = dmCallCamEnabled ? "Camera off" : "Camera";
      dmCallCamBtn.setAttribute("aria-label", dmCallCamEnabled ? "Camera off" : "Camera");
    }
    if (dmCallCamIcon) {
      dmCallCamIcon.innerHTML = dmCallCamEnabled ? DM_CAM_ON_SVG : DM_CAM_OFF_SVG;
    }

    const sharing = Boolean(dmScreenStream);
    if (dmCallScreenBtn) {
      dmCallScreenBtn.classList.toggle("is-active", sharing);
      dmCallScreenBtn.setAttribute("aria-pressed", sharing ? "true" : "false");
      dmCallScreenBtn.title = sharing ? "Stop sharing" : "Share screen";
      dmCallScreenBtn.setAttribute("aria-label", sharing ? "Stop sharing" : "Share screen");
    }
  }

  function endDmVoiceCall(notifyPeer = true) {
    stopDmCallTimer();
    const peerId = dmCallPeerId;
    if (notifyPeer && peerId) {
      socket.emit("dm-call-end", { toUserId: peerId });
    }
    if (dmCallPc) {
      dmCallPc.onicecandidate = null;
      dmCallPc.ontrack = null;
      dmCallPc.onconnectionstatechange = null;
      try { dmCallPc.close(); } catch (_) {}
      dmCallPc = null;
    }
    dmVideoSender = null;
    if (dmScreenStream) {
      dmScreenStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      dmScreenStream = null;
    }
    if (dmLocalAudioStream) {
      dmLocalAudioStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      dmLocalAudioStream = null;
    }
    if (dmRemoteAudio) dmRemoteAudio.srcObject = null;
    if (dmLocalVideo) dmLocalVideo.srcObject = null;
    dmLocalVideo?.classList.remove("is-local-webcam");
    if (dmRemoteVideo) dmRemoteVideo.srcObject = null;
    dmCallPeerId = null;
    dmCallPeerName = "";
    dmCallPeerConv = null;
    dmCallMuted = false;
    dmCallWithVideo = false;
    dmCallCamEnabled = false;
    dmCallRemoteHasVideo = false;
    dmPendingIce = [];
    updateDmCallBanner("");
  }

  function createDmPeerConnection(stream, withVideo) {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    dmCallPc = pc;
    dmVideoSender = null;
    stream.getTracks().forEach((track) => {
      const sender = pc.addTrack(track, stream);
      if (track.kind === "video") dmVideoSender = sender;
    });

    pc.onicecandidate = ({ candidate }) => {
      if (candidate && dmCallPeerId) {
        socket.emit("dm-call-ice", { toUserId: dmCallPeerId, candidate });
      }
    };
    pc.ontrack = (event) => {
      const remoteStream = event.streams?.[0];
      if (!remoteStream) return;
      if (dmRemoteAudio) {
        dmRemoteAudio.srcObject = remoteStream;
        dmRemoteAudio.play?.().catch(() => {});
      }
      if (event.track?.kind === "video" || remoteStream.getVideoTracks().length > 0) {
        dmCallRemoteHasVideo = true;
        if (dmRemoteVideo) {
          dmRemoteVideo.srcObject = remoteStream;
          dmRemoteVideo.play?.().catch(() => {});
        }
        if (event.track?.kind === "video") {
          event.track.onunmute = () => {
            dmCallRemoteHasVideo = true;
            updateDmCallBanner();
          };
          event.track.onmute = () => {
            dmCallRemoteHasVideo = false;
            updateDmCallBanner();
          };
          event.track.onended = () => {
            dmCallRemoteHasVideo = false;
            if (dmRemoteVideo) dmRemoteVideo.srcObject = null;
            updateDmCallBanner();
          };
        }
        updateDmCallBanner();
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        startDmCallTimer();
        updateDmCallBanner(`Connected with ${dmCallPeerName}`);
      } else if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        endDmVoiceCall(false);
      }
    };
    return pc;
  }

  async function replaceOrAddDmVideoTrack(nextTrack, ownerStream) {
    if (!dmCallPc || !dmCallPeerId) return;
    socket.emit("dm-call-video-state", {
      toUserId: dmCallPeerId,
      videoActive: Boolean(nextTrack),
    });
    if (dmVideoSender) {
      await dmVideoSender.replaceTrack(nextTrack || null);
      return;
    }
    if (!nextTrack) return;
    dmVideoSender = dmCallPc.addTrack(nextTrack, ownerStream || dmLocalAudioStream);
    const offer = await dmCallPc.createOffer();
    await dmCallPc.setLocalDescription(offer);
    socket.emit("dm-call-offer", {
      toUserId: dmCallPeerId,
      offer: dmCallPc.localDescription,
      withVideo: true,
      renegotiate: true,
    });
  }

  function syncDmLocalVideoMirror() {
    if (!dmLocalVideo) return;
    dmLocalVideo.classList.toggle("is-local-webcam", Boolean(dmCallCamEnabled && !dmScreenStream));
  }

  async function stopDmScreenShare() {
    if (!dmScreenStream) return;
    dmScreenStream.getTracks().forEach((t) => {
      try { t.stop(); } catch (_) {}
    });
    dmScreenStream = null;
    const camTrack = dmCallCamEnabled ? dmLocalAudioStream?.getVideoTracks?.()[0] || null : null;
    if (dmLocalVideo) {
      dmLocalVideo.srcObject = camTrack ? dmLocalAudioStream : null;
    }
    syncDmLocalVideoMirror();
    dmCallWithVideo = Boolean(camTrack || dmCallRemoteHasVideo);
    await replaceOrAddDmVideoTrack(camTrack, dmLocalAudioStream).catch(() => {});
    updateDmCallBanner();
  }

  async function toggleDmCamera() {
    if (!dmCallPc || !dmCallPeerId) return;
    const existingCam = dmLocalAudioStream?.getVideoTracks?.()[0] || null;
    if (existingCam) {
      dmCallCamEnabled = !dmCallCamEnabled;
      existingCam.enabled = dmCallCamEnabled;
      if (!dmScreenStream) {
        if (dmLocalVideo) {
          dmLocalVideo.srcObject = dmCallCamEnabled ? dmLocalAudioStream : null;
        }
        syncDmLocalVideoMirror();
        await replaceOrAddDmVideoTrack(dmCallCamEnabled ? existingCam : null, dmLocalAudioStream).catch(() => {});
      }
      dmCallWithVideo = Boolean(dmCallCamEnabled || dmScreenStream || dmCallRemoteHasVideo);
      updateDmCallBanner();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showGlobalToast("Camera requires HTTPS or localhost.");
      return;
    }
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
      });
      const camTrack = camStream.getVideoTracks()[0];
      if (!camTrack) return;
      dmLocalAudioStream?.addTrack(camTrack);
      dmCallCamEnabled = true;
      dmCallWithVideo = true;
      if (!dmScreenStream && dmLocalVideo) {
        dmLocalVideo.srcObject = dmLocalAudioStream || camStream;
        dmLocalVideo.play?.().catch(() => {});
        syncDmLocalVideoMirror();
        await replaceOrAddDmVideoTrack(camTrack, dmLocalAudioStream || camStream);
      }
      updateDmCallBanner();
    } catch (_) {
      showGlobalToast("Camera access denied or unavailable.");
    }
  }

  async function toggleDmScreenShare() {
    if (!dmCallPc || !dmCallPeerId) return;
    if (dmScreenStream) {
      await stopDmScreenShare();
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      showGlobalToast("Screen sharing is unavailable in this browser.");
      return;
    }
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = screen.getVideoTracks()[0];
      if (!screenTrack) return;
      dmScreenStream = screen;
      dmCallWithVideo = true;
      screenTrack.onended = () => {
        stopDmScreenShare();
      };
      if (dmLocalVideo) {
        dmLocalVideo.srcObject = screen;
        dmLocalVideo.play?.().catch(() => {});
      }
      syncDmLocalVideoMirror();
      await replaceOrAddDmVideoTrack(screenTrack, screen);
      updateDmCallBanner();
    } catch (_) {
      showGlobalToast("Screen share cancelled or unavailable.");
    }
  }

  async function startDmCall({ video = false } = {}) {
    if (!currentUser?.userId || !dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    if (dmCallPc) {
      endDmVoiceCall(true);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showGlobalToast(`${video ? "Video" : "Voice"} calls require HTTPS or localhost.`);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: Boolean(appSettings.echoCancellation),
          noiseSuppression: Boolean(appSettings.noiseSuppression),
        },
        video: video ? { width: { ideal: 640 }, height: { ideal: 480 } } : false,
      });
      dmLocalAudioStream = stream;
      dmCallPeerConv = { ...dmActiveFriend };
      dmCallPeerId = dmActiveFriend.friendId;
      dmCallPeerName = getDmDisplayName(dmActiveFriend);
      dmCallMuted = false;
      dmCallWithVideo = Boolean(video);
      dmCallCamEnabled = Boolean(video);
      dmCallRemoteHasVideo = false;

      if (video && dmLocalVideo) {
        dmLocalVideo.srcObject = stream;
        dmLocalVideo.play?.().catch(() => {});
      }
      syncDmLocalVideoMirror();

      stopDmCallTimer();
      const pc = createDmPeerConnection(stream, dmCallWithVideo);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit("dm-call-offer", {
        toUserId: dmCallPeerId,
        offer: pc.localDescription,
        withVideo: dmCallWithVideo,
      });
      updateDmCallBanner(`Calling ${dmCallPeerName}...`);
    } catch (_) {
      endDmVoiceCall(false);
      showGlobalToast(
        video ? "Camera or microphone access denied or unavailable." : "Microphone access denied or unavailable."
      );
    }
  }

  async function sendDmWatchRoomInvite() {
    if (!currentUser?.userId || !activeDmFriendId || activeDmFriendId === "saved") return;
    if (dmMenuInviteBtn) dmMenuInviteBtn.disabled = true;
    if (suiMoreInviteBtn) suiMoreInviteBtn.disabled = true;
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: currentUser.userId,
          fullName: currentUser.fullName,
          profilePic: currentUser.profilePic,
          roomType: "temporary",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.roomCode) {
        showGlobalToast(data.error || "Could not create watch room.");
        return;
      }
      sendDmMessage({ text: `Join my Jamming watch room: /room/${data.roomCode}` });
      showGlobalToast(`Watch room #${data.roomCode} invite sent!`);
    } catch (_) {
      showGlobalToast("Server unreachable.");
    } finally {
      if (dmMenuInviteBtn) dmMenuInviteBtn.disabled = false;
      if (suiMoreInviteBtn) suiMoreInviteBtn.disabled = false;
    }
  }

  async function copyTextToClipboard(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(ta);
      return copied;
    } catch (_) {
      return false;
    }
  }

  function closeSuiMoreMenu() {
    if (suiMoreMenu) suiMoreMenu.hidden = true;
    suiMoreBtn?.setAttribute("aria-expanded", "false");
  }

  function openSuiMediaLightbox(src) {
    if (!suiMediaLightbox || !suiLightboxImg || !src) return;
    suiLightboxImg.src = src;
    suiMediaLightbox.hidden = false;
    suiMediaLightbox.setAttribute("aria-hidden", "false");
  }

  function closeSuiMediaLightbox() {
    if (!suiMediaLightbox) return;
    suiMediaLightbox.hidden = true;
    suiMediaLightbox.setAttribute("aria-hidden", "true");
    if (suiLightboxImg) suiLightboxImg.src = "";
  }

  function closeSocialFriendProfileModal() {
    if (!socialFriendProfileModal) return;
    socialFriendProfileModal.hidden = true;
    socialFriendProfileModal.setAttribute("aria-hidden", "true");
  }

  function closeSocialUserInfoModal() {
    closeSocialFriendProfileModal();
    closeSuiMoreMenu();
    closeSuiMediaLightbox();
    if (suiNicknameForm) suiNicknameForm.hidden = true;
    if (suiBlockConfirm) suiBlockConfirm.hidden = true;
    if (socialUserInfoModal) {
      socialUserInfoModal.hidden = true;
      socialUserInfoModal.setAttribute("aria-hidden", "true");
    }
  }

  function extractDmSharedLinks() {
    const seen = new Set();
    const items = [];
    for (let i = dmMessages.length - 1; i >= 0; i--) {
      const msg = dmMessages[i];
      if (!msg?.text) continue;
      const matches = msg.text.match(/(?:https?:\/\/[^\s<>"']+|\/room\/\d{6}\b)/g);
      if (!matches) continue;
      for (const rawLink of matches) {
        const clean = rawLink.replace(/[),.!?;:]+$/, "");
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        items.push({ url: clean, createdAt: msg.createdAt });
      }
    }
    return items;
  }

  function renderSocialUserInfoMediaAndLinks() {
    const isMedia = suiActiveTab !== "links";
    suiTabMedia?.classList.toggle("is-active", isMedia);
    suiTabMedia?.setAttribute("aria-selected", isMedia ? "true" : "false");
    suiTabLinks?.classList.toggle("is-active", !isMedia);
    suiTabLinks?.setAttribute("aria-selected", !isMedia ? "true" : "false");
    if (suiMediaPanel) suiMediaPanel.hidden = !isMedia;
    if (suiLinksPanel) suiLinksPanel.hidden = isMedia;

    if (suiMediaGrid) {
      suiMediaGrid.innerHTML = "";
      const mediaItems = [];
      for (let i = dmMessages.length - 1; i >= 0; i--) {
        const msg = dmMessages[i];
        const safeSrc = sanitizeDmMediaSrc(msg?.mediaUrl);
        if (safeSrc) mediaItems.push({ src: safeSrc });
      }
      mediaItems.forEach(({ src }) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sui-media-thumb-btn";
        btn.setAttribute("aria-label", "View shared media");
        const img = document.createElement("img");
        img.src = src;
        img.alt = "Shared media";
        img.loading = "lazy";
        btn.appendChild(img);
        btn.addEventListener("click", () => openSuiMediaLightbox(src));
        suiMediaGrid.appendChild(btn);
      });
      if (suiMediaEmpty) suiMediaEmpty.hidden = mediaItems.length > 0;
    }

    if (suiLinksList) {
      suiLinksList.innerHTML = "";
      const links = extractDmSharedLinks();
      links.forEach(({ url, createdAt }) => {
        const isRoomInvite = /^\/room\/\d{6}$/.test(url);
        const anchor = document.createElement("a");
        anchor.className = "sui-link-row";
        anchor.href = isRoomInvite ? url : sanitizeSafeUrl(url) || "#";
        if (!isRoomInvite) {
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
        } else {
          anchor.addEventListener("click", (e) => {
            e.preventDefault();
            closeSocialUserInfoModal();
            navigateTo(url);
          });
        }
        const label = document.createElement("span");
        label.className = "sui-link-url";
        label.textContent = isRoomInvite ? `Watch room invite (${url})` : url;
        const timeEl = document.createElement("span");
        timeEl.className = "sui-link-time";
        timeEl.textContent = formatDmSidebarTime(createdAt);
        anchor.appendChild(label);
        anchor.appendChild(timeEl);
        suiLinksList.appendChild(anchor);
      });
      if (suiLinksEmpty) suiLinksEmpty.hidden = links.length > 0;
    }
  }

  function renderSocialUserInfoMuteState() {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    const muted = isDmFriendMuted(dmActiveFriend.friendId);
    if (suiMuteBtn) {
      suiMuteBtn.classList.toggle("is-muted", muted);
      suiMuteBtn.setAttribute("aria-pressed", muted ? "true" : "false");
    }
    if (suiMuteLabel) suiMuteLabel.textContent = muted ? "Unmute" : "Mute";
    if (suiMuteIcon) {
      suiMuteIcon.innerHTML = muted
        ? '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path>'
        : '<path d="M13.73 21a2 2 0 0 1-3.46 0"></path><path d="M18.63 13A17.89 17.89 0 0 1 18 8"></path><path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14"></path><path d="M18 8a6 6 0 0 0-9.33-5"></path><line x1="1" y1="1" x2="23" y2="23"></line>';
    }
  }

  function resolveFriendContactInfo(friend) {
    const cleanHandle =
      typeof friend?.username === "string" ? friend.username.trim().replace(/^@+/, "") : "";
    if (cleanHandle) return { value: `@${cleanHandle}`, label: "Username" };
    if (typeof friend?.phone === "string" && friend.phone.trim()) {
      return { value: friend.phone.trim(), label: "Mobile" };
    }
    if (typeof friend?.email === "string" && friend.email.trim()) {
      return { value: friend.email.trim(), label: "Email" };
    }
    if (typeof friend?.website === "string" && friend.website.trim()) {
      return { value: friend.website.trim(), label: "Info" };
    }
    if (typeof friend?.bio === "string" && friend.bio.trim()) {
      return { value: friend.bio.trim(), label: "Info" };
    }
    return {
      value: `@${friend?.userId || friend?.friendId || "jammer"}`,
      label: "Info",
    };
  }

  function renderSocialUserInfoCard() {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    renderDmAvatarWrap(suiAvatarWrap, dmActiveFriend);
    if (suiDisplayName) suiDisplayName.textContent = getDmDisplayName(dmActiveFriend);
    const contact = resolveFriendContactInfo(dmActiveFriend);
    suiContactCopyValue = contact.value;
    if (suiContactValue) suiContactValue.textContent = contact.value;
    if (suiContactLabel) suiContactLabel.textContent = contact.label;
    renderSocialUserInfoMuteState();
    renderSocialUserInfoMediaAndLinks();
  }

  function renderSocialFriendProfileCard() {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    const friend = dmActiveFriend;

    const cleanPic = typeof friend.profilePic === "string" ? friend.profilePic.trim() : "";
    if (sfpAvatarFallback) {
      sfpAvatarFallback.style.background = getAvatarGradient(friend.userId || friend.friendId || friend.fullName);
      sfpAvatarFallback.textContent = getAvatarInitials(friend.fullName);
    }
    if (sfpAvatarImg && cleanPic) {
      sfpAvatarImg.hidden = false;
      sfpAvatarImg.src = resolveAssetSrc(cleanPic, "img/dev.jpg");
      sfpAvatarImg.alt = `${friend.fullName || "Friend"} avatar`;
      sfpAvatarImg.onerror = () => {
        sfpAvatarImg.hidden = true;
        if (sfpAvatarFallback) sfpAvatarFallback.hidden = false;
      };
      if (sfpAvatarFallback) sfpAvatarFallback.hidden = true;
    } else {
      if (sfpAvatarImg) sfpAvatarImg.hidden = true;
      if (sfpAvatarFallback) sfpAvatarFallback.hidden = false;
    }

    const displayPresenceKey = getDisplayPresenceForUser(friend, { isSelf: false });
    const displayPresenceMeta = PRESENCE_META[displayPresenceKey] || PRESENCE_META.offline;

    if (sfpStatusDot) {
      sfpStatusDot.classList.remove("is-online", "is-idle", "is-benching", "is-dnd", "is-ghosted", "is-offline");
      sfpStatusDot.classList.add(`is-${displayPresenceKey}`);
      sfpStatusDot.title = displayPresenceMeta.label;
      sfpStatusDot.setAttribute("aria-label", displayPresenceMeta.label);
    }

    const cleanThought = typeof friend.status === "string" ? friend.status.trim() : "";
    if (sfpThoughtText) {
      sfpThoughtText.textContent = cleanThought || "What's in your mind...";
      sfpThoughtText.classList.toggle("is-placeholder", !cleanThought);
    }

    if (sfpDisplayName) {
      sfpDisplayName.textContent = (friend.fullName || "").trim() || "Jammer";
    }

    const rawHandle = typeof friend.username === "string" ? friend.username.trim().replace(/^@+/, "") : "";
    const cleanPronouns = typeof friend.pronouns === "string" ? friend.pronouns.trim() : "";
    const cleanCountry = typeof friend.country === "string" ? friend.country.trim() : "";

    if (sfpUsername) {
      sfpUsername.textContent = rawHandle ? `@${rawHandle}` : "";
      sfpUsername.hidden = !rawHandle;
    }
    if (sfpPronouns) {
      sfpPronouns.textContent = cleanPronouns;
      sfpPronouns.hidden = !cleanPronouns;
      sfpPronouns.classList.toggle("no-dot", !rawHandle);
    }
    if (sfpCountry) {
      sfpCountry.textContent = cleanCountry;
      sfpCountry.hidden = !cleanCountry;
      sfpCountry.classList.toggle("no-dot", !rawHandle && !cleanPronouns);
    }

    const cleanGenres = typeof friend.favoriteGenre === "string" ? friend.favoriteGenre.trim() : "";
    if (sfpGenres) {
      sfpGenres.textContent = cleanGenres;
      sfpGenres.hidden = !cleanGenres;
    }

    const cleanBio = typeof friend.bio === "string" ? friend.bio.trim() : "";
    if (sfpBio) {
      if (cleanBio) {
        sfpBio.classList.remove("is-placeholder");
        renderLinkifiedBio(sfpBio, cleanBio);
      } else {
        sfpBio.classList.add("is-placeholder");
        sfpBio.textContent = "No bio yet";
      }
    }

    if (sfpMemberSince) {
      sfpMemberSince.textContent = formatMemberSince(friend.createdAt) || "Unknown";
    }

    renderLiveActivitySection(
      sfpActivitySection,
      sfpActivityCard,
      friend.activity || null,
      {
        isSelf: false,
        onCloseModal: () => closeSocialFriendProfileModal(),
      }
    );

    const socialLinks = getClientSocialLinks(friend);
    if (sfpSocialLinks) {
      sfpSocialLinks.innerHTML = "";
      socialLinks.forEach((link) => {
        sfpSocialLinks.appendChild(
          createPublicSocialLinkRow(link, "sfp-connection-pill", "sfp-connection-left", "sfp-ext-arrow")
        );
      });
    }

    const liveTrack =
      friend.spotifyDisplayAsStatus !== false &&
      friend.friendId === partnerUserId &&
      partnerSpotifyTrack?.isPlaying &&
      partnerSpotifyTrack?.title
        ? partnerSpotifyTrack
        : null;
    const hasSpotify = Boolean(
      friend.spotifyConnected && friend.spotifyDisplayOnProfile !== false
    );
    if (sfpSpotifyRow && sfpSpotifyLabel) {
      if (hasSpotify) {
        sfpSpotifyRow.hidden = false;
        sfpSpotifyRow.href = parseSafeHttpUrl(liveTrack?.songUrl) || "https://open.spotify.com";
        sfpSpotifyLabel.textContent = liveTrack
          ? `${liveTrack.title}${liveTrack.artist ? ` — ${liveTrack.artist}` : ""}`
          : "Spotify";
      } else {
        sfpSpotifyRow.hidden = true;
      }
    }

    if (sfpConnectionsEmpty) {
      sfpConnectionsEmpty.hidden = Boolean(socialLinks.length > 0 || hasSpotify);
    }
  }

  async function openSocialFriendProfileModal() {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages || !socialFriendProfileModal) return;
    const targetId = dmActiveFriend.friendId || dmActiveFriend.userId;
    closeSuiMoreMenu();
    renderSocialFriendProfileCard();
    socialFriendProfileModal.hidden = false;
    socialFriendProfileModal.setAttribute("aria-hidden", "false");
    if (!targetId) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(targetId)}`, {
        credentials: "include",
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.user && dmActiveFriend && (dmActiveFriend.friendId === targetId || dmActiveFriend.userId === targetId)) {
        dmActiveFriend = { ...dmActiveFriend, ...data.user };
        const conv = dmConversations.find((c) => c.friendId === targetId);
        if (conv) {
          conv.isOnline = Boolean(data.user.isOnline);
          conv.presence = data.user.presence || conv.presence;
          conv.activity = data.user.activity ?? null;
        }
        if (!socialFriendProfileModal.hidden) {
          renderSocialFriendProfileCard();
        }
      }
    } catch (_) {}
  }

  function openSocialUserInfoModal() {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages || !socialUserInfoModal) return;
    closeDmPopovers();
    closeSuiMoreMenu();
    closeSuiMediaLightbox();
    closeSocialFriendProfileModal();
    if (suiNicknameForm) suiNicknameForm.hidden = true;
    if (suiBlockConfirm) suiBlockConfirm.hidden = true;
    suiActiveTab = "media";
    renderSocialUserInfoCard();
    socialUserInfoModal.hidden = false;
    socialUserInfoModal.setAttribute("aria-hidden", "false");
  }

  dmBackHomeBtn?.addEventListener("click", () => navigateTo("/"));
  dmSearchInput?.addEventListener("input", handleDmSearchInput);

  dmHeaderMoreBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!dmHeaderMoreMenu) return;
    const willOpen = dmHeaderMoreMenu.hidden;
    closeDmPopovers();
    closeDmMessageMenus();
    dmHeaderMoreMenu.hidden = !willOpen;
    dmHeaderMoreBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
  });

  dmMenuVideoBtn?.addEventListener("click", () => {
    closeDmHeaderMoreMenu();
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    startDmCall({ video: true });
  });

  dmMenuInviteBtn?.addEventListener("click", async () => {
    closeDmHeaderMoreMenu();
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    await sendDmWatchRoomInvite();
  });

  dmMenuWallpaperBtn?.addEventListener("click", () => {
    closeDmHeaderMoreMenu();
    openDmWallpaperModal();
  });

  dmMenuBlockBtn?.addEventListener("click", () => {
    closeDmHeaderMoreMenu();
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    const labelName = getDmDisplayName(dmActiveFriend);
    openDmActionConfirmModal({
      title: "Block contact",
      body: `Block and remove ${labelName} from your friends list?`,
      confirmText: "Block contact",
      onConfirm: blockActiveDmFriend,
    });
  });

  dmMenuDeleteChatBtn?.addEventListener("click", () => {
    closeDmHeaderMoreMenu();
    if (!activeDmFriendId) return;
    openDmActionConfirmModal({
      title: "Delete all chat",
      body: "Delete all messages in this conversation? This cannot be undone.",
      confirmText: "Delete all chat",
      onConfirm: clearActiveDmConversation,
    });
  });

  dmChatBackBtn?.addEventListener("click", () => {
    closeDmHeaderMoreMenu();
    closeDmPopovers();
    navigateTo("/social");
  });

  dmMenuExitBtn?.addEventListener("click", () => {
    closeDmHeaderMoreMenu();
    navigateTo("/social");
  });

  dmForwardCloseBtn?.addEventListener("click", closeDmForwardModal);
  dmForwardModal?.addEventListener("click", (e) => {
    if (e.target === dmForwardModal) closeDmForwardModal();
  });
  dmForwardSearchInput?.addEventListener("input", renderDmForwardList);

  dmWallpaperCloseBtn?.addEventListener("click", closeDmWallpaperModal);
  dmWallpaperModal?.addEventListener("click", (e) => {
    if (e.target === dmWallpaperModal) closeDmWallpaperModal();
  });
  dmWallpaperPresets?.querySelectorAll(".dm-wallpaper-swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      saveDmChatWallpaper({ type: "preset", value: sw.dataset.wallpaper || "default" });
      openDmWallpaperModal();
      showGlobalToast("Wallpaper updated.");
    });
  });
  dmWallpaperUrlForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const url = dmWallpaperUrlInput?.value.trim() || "";
    if (!sanitizeDmMediaSrc(url)) {
      showGlobalToast("Please enter a valid HTTP(S) image URL.");
      return;
    }
    saveDmChatWallpaper({ type: "url", value: url });
    closeDmWallpaperModal();
    showGlobalToast("Wallpaper applied.");
  });
  dmWallpaperUploadBtn?.addEventListener("click", () => dmWallpaperFileInput?.click());
  dmWallpaperFileInput?.addEventListener("change", () => {
    const file = dmWallpaperFileInput.files?.[0];
    dmWallpaperFileInput.value = "";
    if (!file || !file.type?.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      if (!raw) return;
      const optimized = raw.length > 200000 ? await resizeDmImageDataUrl(raw) : raw;
      saveDmChatWallpaper({ type: "url", value: optimized });
      closeDmWallpaperModal();
      showGlobalToast("Custom wallpaper applied.");
    };
    reader.readAsDataURL(file);
  });
  dmWallpaperResetBtn?.addEventListener("click", () => {
    saveDmChatWallpaper({ type: "preset", value: "default" });
    closeDmWallpaperModal();
    showGlobalToast("Wallpaper reset to default.");
  });

  dmActionConfirmCancel?.addEventListener("click", closeDmActionConfirmModal);
  dmActionConfirmModal?.addEventListener("click", (e) => {
    if (e.target === dmActionConfirmModal) closeDmActionConfirmModal();
  });
  dmActionConfirmSubmit?.addEventListener("click", async () => {
    if (!dmPendingConfirmAction) return;
    if (dmActionConfirmSubmit) dmActionConfirmSubmit.disabled = true;
    try {
      await dmPendingConfirmAction();
    } catch (err) {
      showGlobalToast(err?.message || "Action failed.");
    } finally {
      if (dmActionConfirmSubmit) dmActionConfirmSubmit.disabled = false;
    }
  });

  dmHeaderProfileBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    openSocialUserInfoModal();
  });

  suiCloseBtn?.addEventListener("click", closeSocialUserInfoModal);
  suiAccountBtn?.addEventListener("click", openSocialFriendProfileModal);
  sfpCloseBtn?.addEventListener("click", closeSocialFriendProfileModal);
  socialFriendProfileModal?.addEventListener("click", (e) => {
    if (e.target === socialFriendProfileModal) {
      closeSocialFriendProfileModal();
    }
  });
  socialUserInfoModal?.addEventListener("click", (e) => {
    if (e.target === socialUserInfoModal) {
      closeSocialUserInfoModal();
      return;
    }
    if (
      suiMoreMenu &&
      !suiMoreMenu.hidden &&
      !e.target.closest?.(".sui-more-anchor")
    ) {
      closeSuiMoreMenu();
    }
  });

  suiEditBtn?.addEventListener("click", () => {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages || !suiNicknameForm) return;
    const willOpen = suiNicknameForm.hidden;
    suiNicknameForm.hidden = !willOpen;
    if (willOpen && suiNicknameInput) {
      suiNicknameInput.value =
        dmFriendNicknames[dmActiveFriend.friendId] || dmActiveFriend.fullName || "";
      suiNicknameInput.focus();
      suiNicknameInput.select();
    }
  });

  suiNicknameForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    const fid = dmActiveFriend.friendId;
    const trimmed = suiNicknameInput?.value.trim() || "";
    if (trimmed && trimmed !== dmActiveFriend.fullName) {
      dmFriendNicknames[fid] = trimmed;
    } else {
      delete dmFriendNicknames[fid];
    }
    saveStoredJson(DM_NICKNAMES_STORAGE_KEY, dmFriendNicknames);
    suiNicknameForm.hidden = true;
    renderDmConversationList();
    renderDmHeader();
    renderSocialUserInfoCard();
    showGlobalToast(trimmed ? `Nickname updated to ${trimmed}.` : "Nickname reset.");
  });

  suiNicknameReset?.addEventListener("click", () => {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    delete dmFriendNicknames[dmActiveFriend.friendId];
    saveStoredJson(DM_NICKNAMES_STORAGE_KEY, dmFriendNicknames);
    if (suiNicknameForm) suiNicknameForm.hidden = true;
    renderDmConversationList();
    renderDmHeader();
    renderSocialUserInfoCard();
    showGlobalToast("Nickname cleared.");
  });

  suiCallBtn?.addEventListener("click", () => {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    closeSocialUserInfoModal();
    startDmCall({ video: false });
  });

  suiMuteBtn?.addEventListener("click", () => {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    const fid = dmActiveFriend.friendId;
    if (dmMutedFriends.has(fid)) {
      dmMutedFriends.delete(fid);
      showGlobalToast(`Notifications unmuted for ${getDmDisplayName(dmActiveFriend)}.`);
    } else {
      dmMutedFriends.add(fid);
      markDmNotificationsRead({ senderId: fid, remove: true });
      showGlobalToast(`Notifications muted for ${getDmDisplayName(dmActiveFriend)}.`);
    }
    saveStoredJson(DM_MUTED_STORAGE_KEY, Array.from(dmMutedFriends));
    renderSocialUserInfoMuteState();
  });

  function toggleSuiMoreMenu(e) {
    e.stopPropagation();
    if (!suiMoreMenu) return;
    const willOpen = suiMoreMenu.hidden;
    suiMoreMenu.hidden = !willOpen;
    suiMoreBtn?.setAttribute("aria-expanded", willOpen ? "true" : "false");
  }

  suiMoreBtn?.addEventListener("click", toggleSuiMoreMenu);

  suiMoreVideoBtn?.addEventListener("click", () => {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    closeSocialUserInfoModal();
    startDmCall({ video: true });
  });

  suiMoreInviteBtn?.addEventListener("click", async () => {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    closeSocialUserInfoModal();
    await sendDmWatchRoomInvite();
  });

  suiMoreShareBtn?.addEventListener("click", async () => {
    if (!dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    closeSuiMoreMenu();
    const cleanHandle =
      typeof dmActiveFriend.username === "string"
        ? dmActiveFriend.username.trim().replace(/^@+/, "")
        : "";
    const shareText = cleanHandle
      ? `@${cleanHandle}`
      : `${window.location.origin}/social/${encodeURIComponent(dmActiveFriend.friendId)}`;
    const copied = await copyTextToClipboard(shareText);
    showGlobalToast(copied ? `Copied ${shareText} to clipboard.` : `Contact: ${shareText}`);
  });

  suiMoreBlockBtn?.addEventListener("click", () => {
    closeSuiMoreMenu();
    if (suiBlockConfirm) suiBlockConfirm.hidden = false;
  });

  suiBlockCancelBtn?.addEventListener("click", () => {
    if (suiBlockConfirm) suiBlockConfirm.hidden = true;
  });

  suiBlockSubmitBtn?.addEventListener("click", async () => {
    if (!currentUser?.userId || !dmActiveFriend || dmActiveFriend.isSavedMessages) return;
    if (suiBlockSubmitBtn) suiBlockSubmitBtn.disabled = true;
    try {
      await blockActiveDmFriend();
    } catch (err) {
      showGlobalToast(err?.message || "Server unreachable.");
    } finally {
      if (suiBlockSubmitBtn) suiBlockSubmitBtn.disabled = false;
    }
  });

  suiContactCard?.addEventListener("click", async () => {
    if (!suiContactCopyValue) return;
    const copied = await copyTextToClipboard(suiContactCopyValue);
    showGlobalToast(copied ? `Copied ${suiContactCopyValue}` : suiContactCopyValue);
  });

  suiTabMedia?.addEventListener("click", () => {
    suiActiveTab = "media";
    renderSocialUserInfoMediaAndLinks();
  });

  suiTabLinks?.addEventListener("click", () => {
    suiActiveTab = "links";
    renderSocialUserInfoMediaAndLinks();
  });

  suiLightboxClose?.addEventListener("click", closeSuiMediaLightbox);
  suiMediaLightbox?.addEventListener("click", (e) => {
    if (e.target === suiMediaLightbox) closeSuiMediaLightbox();
  });

  dmCancelReplyBtn?.addEventListener("click", clearDmReplyTarget);

  function resizeDmComposerInput() {
    if (!dmMessageInput) return;
    if (dmMessageInput.style) {
      dmMessageInput.style.height = "auto";
      if (typeof dmMessageInput.scrollHeight === "number" && dmMessageInput.scrollHeight > 0) {
        dmMessageInput.style.height = `${Math.min(112, dmMessageInput.scrollHeight)}px`;
      }
    }
    dmComposerArea?.classList.toggle("is-multiline", Boolean(dmMessageInput.value?.includes("\n")));
  }

  dmComposerForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = dmMessageInput?.value.trim() || "";
    if (!text) return;
    if (dmEditingMessage?._id) {
      const targetMsg = dmEditingMessage;
      clearDmReplyTarget();
      if (dmMessageInput) dmMessageInput.value = "";
      resizeDmComposerInput();
      socket.emit(
        "dm-edit",
        { messageId: targetMsg._id, text, userId: currentUser?.userId },
        (ack) => {
          if (!ack?.ok) {
            showGlobalToast(ack?.error || "Could not edit message.");
            return;
          }
          if (ack.message) applyDmMessageEditLocally(ack.message);
        }
      );
      return;
    }
    sendDmMessage({ text });
    if (dmMessageInput) dmMessageInput.value = "";
    resizeDmComposerInput();
    if (activeDmFriendId && activeDmFriendId !== "saved") {
      clearTimeout(dmLocalTypingTimer);
      socket.emit("dm-stop-typing", { receiverId: activeDmFriendId });
    }
  });

  dmSendBtn?.addEventListener("click", () => {
    if (typeof dmComposerForm?.requestSubmit === "function") {
      dmComposerForm.requestSubmit();
    } else {
      dmComposerForm?.dispatchEvent(
        typeof Event === "function"
          ? new Event("submit", { cancelable: true })
          : { type: "submit", preventDefault: () => {} }
      );
    }
  });

  // Under 1024px: left-to-right swipe & double-click/double-tap to reply on Social DMs
  bindCompactReplyGestures(dmMessagesContainer, {
    rowSelector: ".dm-msg-row",
    bubbleSelector: ".dm-bubble",
    getMessageByRow: (row) => {
      const msgId = row?.dataset?.dmId || "";
      if (!msgId) return null;
      return dmMessages.find((m) => String(m._id || "") === msgId) || null;
    },
    onReply: (msg) => {
      closeDmMessageMenus();
      setDmReplyTarget(msg);
      dmMessageInput?.focus();
    },
  });

  dmMessageInput?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    const enterSends = Boolean(chatSettings.enterToSend);
    const shouldSend = enterSends
      ? !e.shiftKey
      : Boolean(e.ctrlKey || e.metaKey);
    if (!shouldSend) return;
    e.preventDefault();
    if (typeof dmComposerForm?.requestSubmit === "function") {
      dmComposerForm.requestSubmit();
    } else {
      dmComposerForm?.dispatchEvent(
        typeof Event === "function"
          ? new Event("submit", { cancelable: true })
          : { type: "submit", preventDefault: () => {} }
      );
    }
  });

  function applyDmMessageEditLocally(updatedMsg) {
    if (!updatedMsg?._id) return;
    const local = dmMessages.find((m) => m._id === updatedMsg._id);
    if (local) {
      local.text = updatedMsg.text;
      local.editedAt = updatedMsg.editedAt;
    }
    for (const cached of dmMessagesCache.values()) {
      const cachedMsg = cached?.messages?.find((m) => m._id === updatedMsg._id);
      if (cachedMsg) {
        cachedMsg.text = updatedMsg.text;
        cachedMsg.editedAt = updatedMsg.editedAt;
      }
    }
    const row = dmMessagesContainer?.querySelector(`[data-dm-id="${updatedMsg._id}"]`);
    if (row) {
      const bubble = row.querySelector(".dm-bubble");
      if (bubble) {
        bubble.classList.toggle("is-emoji-only", isDmEmojiOnly(local || updatedMsg));
        bubble.classList.toggle("is-emoji-plain", isDmAnyEmojiOnly(local || updatedMsg));
        const textNode = bubble.querySelector(".dm-msg-text");
        if (textNode) {
          textNode.textContent = updatedMsg.text || "";
        } else if (updatedMsg.text) {
          const footerEl = bubble.querySelector(".dm-bubble-footer");
          const span = document.createElement("div");
          span.className = "dm-msg-text";
          span.textContent = updatedMsg.text;
          bubble.insertBefore?.(span, footerEl || null) || bubble.appendChild(span);
        }
        const footerEl = bubble.querySelector(".dm-bubble-footer");
        if (footerEl && updatedMsg.editedAt && !footerEl.querySelector(".dm-msg-edited")) {
          const ed = document.createElement("span");
          ed.className = "dm-msg-edited";
          ed.textContent = "edited";
          const tEl = footerEl.querySelector(".dm-msg-time");
          if (footerEl.insertBefore && tEl) footerEl.insertBefore(ed, tEl);
          else footerEl.appendChild(ed);
        }
      }
    }
    if (activeDmFriendId) {
      const conv =
        activeDmFriendId === "saved"
          ? dmSavedConversation
          : dmConversations.find((c) => c.friendId === activeDmFriendId);
      if (conv?.lastMessage?._id === updatedMsg._id) {
        conv.lastMessage = { ...conv.lastMessage, text: updatedMsg.text };
        renderDmConversationList();
      }
    }
  }

  dmMessageInput?.addEventListener("input", () => {
    resizeDmComposerInput();
    if (!activeDmFriendId || activeDmFriendId === "saved") return;
    socket.emit("dm-typing", { receiverId: activeDmFriendId });
    clearTimeout(dmLocalTypingTimer);
    dmLocalTypingTimer = setTimeout(() => {
      socket.emit("dm-stop-typing", { receiverId: activeDmFriendId });
    }, 1200);
  });

  dmAttachBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = Boolean(dmAttachPopover?.hidden);
    closeDmPopovers();
    if (dmAttachPopover) dmAttachPopover.hidden = !willOpen;
    if (willOpen) {
      if (dmGifSearchInput) dmGifSearchInput.value = "";
      loadDmGifs("");
    }
  });

  dmAttachPopover?.addEventListener("click", (e) => e.stopPropagation());
  dmEmojiPopover?.addEventListener("click", (e) => e.stopPropagation());

  dmGifSearchInput?.addEventListener("input", (e) => {
    clearTimeout(dmGifSearchTimer);
    dmGifSearchTimer = setTimeout(() => {
      loadDmGifs(e.target.value.trim());
    }, 300);
  });

  dmUploadImageBtn?.addEventListener("click", () => dmImageInput?.click());
  dmImageInput?.addEventListener("change", () => {
    const file = dmImageInput.files?.[0];
    dmImageInput.value = "";
    if (!file || !file.type?.startsWith("image/")) {
      if (file) showGlobalToast("Please select a valid image file.");
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      if (!raw) return;
      const optimized = raw.length > 150000 ? await resizeDmImageDataUrl(raw) : raw;
      sendDmMessage({ mediaUrl: optimized });
      closeDmPopovers();
    };
    reader.readAsDataURL(file);
  });

  dmEmojiBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = Boolean(dmEmojiPopover?.hidden);
    closeDmPopovers();
    if (dmEmojiPopover) dmEmojiPopover.hidden = !willOpen;
    if (willOpen) {
      ensureDmEmojiPickerReady();
      if (dmEmojiSearch?.value) {
        dmEmojiSearch.value = "";
        renderDmEmojiSections("");
      } else {
        refreshRecentEmojiSection();
      }
      if (dmEmojiScroll) dmEmojiScroll.scrollTop = 0;
    }
  });

  document.addEventListener("click", (e) => {
    closeDmPopovers();
    if (dmHeaderMoreMenu && !dmHeaderMoreMenu.hidden && !e?.target?.closest?.(".dm-header-more-anchor")) {
      closeDmHeaderMoreMenu();
    }
    if (!e?.target?.closest?.(".dm-msg-more-anchor")) {
      closeDmMessageMenus();
    }
  });

  dmChatSearchBtn?.addEventListener("click", () => {
    if (!dmInchatSearchBar) return;
    const willOpen = dmInchatSearchBar.hidden;
    dmInchatSearchBar.hidden = !willOpen;
    if (willOpen) {
      dmInchatSearchInput?.focus();
    } else {
      if (dmInchatSearchInput) dmInchatSearchInput.value = "";
      runDmInChatSearch();
    }
  });

  dmInchatSearchInput?.addEventListener("input", runDmInChatSearch);
  dmInchatSearchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (dmSearchMatches.length > 0) {
        dmSearchMatchIndex = (dmSearchMatchIndex - 1 + dmSearchMatches.length) % dmSearchMatches.length;
        focusDmSearchMatch();
      }
    } else if (e.key === "Escape") {
      dmInchatCloseBtn?.click();
    }
  });
  dmInchatPrevBtn?.addEventListener("click", () => {
    if (!dmSearchMatches.length) return;
    dmSearchMatchIndex = (dmSearchMatchIndex - 1 + dmSearchMatches.length) % dmSearchMatches.length;
    focusDmSearchMatch();
  });
  dmInchatNextBtn?.addEventListener("click", () => {
    if (!dmSearchMatches.length) return;
    dmSearchMatchIndex = (dmSearchMatchIndex + 1) % dmSearchMatches.length;
    focusDmSearchMatch();
  });
  dmInchatCloseBtn?.addEventListener("click", () => {
    if (dmInchatSearchBar) dmInchatSearchBar.hidden = true;
    if (dmInchatSearchInput) dmInchatSearchInput.value = "";
    runDmInChatSearch();
  });

  dmVoiceCallBtn?.addEventListener("click", () => startDmCall({ video: false }));
  dmCallMuteBtn?.addEventListener("click", () => {
    if (!dmLocalAudioStream) return;
    dmCallMuted = !dmCallMuted;
    dmLocalAudioStream.getAudioTracks().forEach((t) => {
      t.enabled = !dmCallMuted;
    });
    updateDmCallBanner();
  });
  dmCallCamBtn?.addEventListener("click", toggleDmCamera);
  dmCallScreenBtn?.addEventListener("click", toggleDmScreenShare);
  dmCallHangupBtn?.addEventListener("click", () => endDmVoiceCall(true));

  dmIncomingAcceptBtn?.addEventListener("click", async () => {
    const incoming = dmIncomingOffer;
    if (!incoming) return;
    const withVideo = Boolean(incoming.withVideo);
    hideIncomingDmCallBanner();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: Boolean(appSettings.echoCancellation),
          noiseSuppression: Boolean(appSettings.noiseSuppression),
        },
        video: withVideo ? { width: { ideal: 640 }, height: { ideal: 480 } } : false,
      });
      dmLocalAudioStream = stream;
      dmCallPeerId = incoming.fromUserId;
      dmCallPeerConv =
        dmConversations.find((c) => c.friendId === incoming.fromUserId) || {
          friendId: incoming.fromUserId,
          fullName: incoming.fromName || "Friend",
          profilePic: incoming.fromProfilePic || "",
        };
      dmCallPeerName = getDmDisplayName(dmCallPeerConv);
      dmCallMuted = false;
      dmCallWithVideo = withVideo;
      dmCallCamEnabled = withVideo;
      dmCallRemoteHasVideo = withVideo;

      if (withVideo && dmLocalVideo) {
        dmLocalVideo.srcObject = stream;
        dmLocalVideo.play?.().catch(() => {});
      }
      syncDmLocalVideoMirror();

      const pc = createDmPeerConnection(stream, withVideo);

      await pc.setRemoteDescription(new RTCSessionDescription(incoming.offer));
      while (dmPendingIce.length > 0) {
        await pc.addIceCandidate(new RTCIceCandidate(dmPendingIce.shift())).catch(() => {});
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit("dm-call-answer", {
        toUserId: dmCallPeerId,
        answer: pc.localDescription,
        withVideo,
      });
      startDmCallTimer();
      updateDmCallBanner(`Connected with ${dmCallPeerName}`);
      if (!activeSocialView || activeDmFriendId !== dmCallPeerId) {
        const routeConv = resolveDmConversationTarget(dmCallPeerId) || dmCallPeerConv;
        navigateTo(getDmRoutePath(routeConv));
      }
    } catch (_) {
      socket.emit("dm-call-decline", { toUserId: incoming.fromUserId });
      endDmVoiceCall(false);
      showGlobalToast(
        withVideo ? "Camera or microphone access denied or unavailable." : "Microphone access denied or unavailable."
      );
    }
  });

  dmIncomingDeclineBtn?.addEventListener("click", () => {
    if (dmIncomingOffer?.fromUserId) {
      socket.emit("dm-call-decline", { toUserId: dmIncomingOffer.fromUserId });
    }
    hideIncomingDmCallBanner();
  });

  socket.on("receive-dm", (msg) => {
    if (!currentUser?.userId || !msg) return;
    const isSaved = msg.senderId === currentUser.userId && msg.receiverId === currentUser.userId;
    const otherId = isSaved
      ? "saved"
      : msg.senderId === currentUser.userId
      ? msg.receiverId
      : msg.senderId;

    updateDmConversationSummary(msg);
    const cacheEntry = dmMessagesCache.get(otherId);
    if (cacheEntry && Array.isArray(cacheEntry.messages)) {
      cacheEntry.messages = mergeDmMessagesChronological(cacheEntry.messages, [msg]);
    }

    if (isViewingDmConversation(otherId)) {
      if (!renderedDmIds.has(msg._id)) {
        dmMessages.push(msg);
        const appendedRow = appendDmMessage(msg, true);
        maybeTriggerDmEmojiBurst(msg.text, appendedRow);
        if (socialUserInfoModal && !socialUserInfoModal.hidden) {
          renderSocialUserInfoMediaAndLinks();
        }
      }
      if (!isSaved && msg.senderId !== currentUser.userId && document.visibilityState === "visible") {
        socket.emit("dm-mark-read", { friendId: otherId });
      }
    } else if (isViewingRoomSocialFriend(otherId)) {
      if (!roomSocialRenderedIds.has(msg._id)) {
        roomSocialMessages.push(msg);
        appendRoomSocialMessage(msg, true);
      }
      if (!isSaved && msg.senderId !== currentUser.userId && document.visibilityState === "visible") {
        socket.emit("dm-mark-read", { friendId: otherId });
      }
    } else if (!isSaved && msg.senderId !== currentUser.userId && !isDmFriendMuted(msg.senderId)) {
      handleIncomingDmNotification(msg);
    }
  });

  socket.on("dm-read", ({ byUserId, friendId } = {}) => {
    if (!currentUser?.userId) return;
    const otherId = byUserId === currentUser.userId ? friendId : byUserId;
    const conv = dmConversations.find((c) => c.friendId === otherId);
    let convChanged = false;
    if (conv?.lastMessage && conv.lastMessage.senderId === currentUser.userId && !conv.lastMessage.read) {
      conv.lastMessage.read = true;
      convChanged = true;
    }
    if (conv && byUserId === currentUser.userId && conv.unreadCount > 0) {
      conv.unreadCount = 0;
      convChanged = true;
      markDmNotificationsRead({ senderId: otherId });
    }
    if (convChanged) {
      renderDmConversationList();
    }
    if (isViewingDmConversation(otherId)) {
      dmMessages.forEach((m) => {
        if (m.senderId === currentUser.userId) m.read = true;
      });
    }
  });

  socket.on("dm-reacted", ({ messageId, reactions } = {}) => {
    if (!messageId) return;
    const msg = dmMessages.find((m) => m._id === messageId);
    if (msg) {
      msg.reactions = Array.isArray(reactions) ? reactions : [];
      const row = dmMessagesContainer?.querySelector(`[data-dm-id="${messageId}"]`);
      const wrap = row?.querySelector(".dm-msg-reactions");
      if (wrap) renderDmMessageReactions(msg, wrap);
    }
  });

  socket.on("dm-edited", ({ message } = {}) => {
    if (message?._id) {
      applyDmMessageEditLocally(message);
      const localRoom = roomSocialMessages.find((m) => m._id === message._id);
      if (localRoom) {
        localRoom.text = message.text;
        localRoom.editedAt = message.editedAt;
        const row = roomSocialMessagesEl?.querySelector(`[data-room-dm-id="${message._id}"]`);
        const txtEl = row?.querySelector(".room-social-msg-text");
        if (txtEl) txtEl.textContent = message.text || "";
      }
    }
  });

  socket.on("dm-deleted", ({ messageId, lastMessage } = {}) => {
    if (messageId) {
      markDmNotificationsRead({ notifId: messageId, remove: true });
      removeDmMessageLocally(messageId, lastMessage);
      const idx = roomSocialMessages.findIndex((m) => m._id === messageId);
      if (idx >= 0) {
        roomSocialMessages.splice(idx, 1);
        roomSocialRenderedIds.delete(messageId);
        roomSocialMessagesEl?.querySelector(`[data-room-dm-id="${messageId}"]`)?.remove();
      }
    }
  });

  socket.on("dm-cleared", ({ byUserId, friendId, senderId, receiverId, isSaved } = {}) => {
    if (!currentUser?.userId) return;
    const otherId = isSaved
      ? "saved"
      : senderId === currentUser.userId
      ? receiverId
      : senderId || byUserId || friendId;
    if (otherId) {
      clearDmConversationLocally(otherId);
      if (isViewingRoomSocialFriend(otherId)) {
        roomSocialMessages = [];
        roomSocialRenderedIds.clear();
        if (roomSocialMessagesEl) roomSocialMessagesEl.innerHTML = "";
      }
    }
  });

  function handleIncomingUserStatusUpdate({ userId, isOnline, presence, activity, lastSeenAt } = {}) {
    if (!userId) return;
    const hasPresence = typeof presence === "string" && presence.trim() !== "";
    const hasActivity = activity !== undefined;

    const conv = dmConversations.find((c) => c.friendId === userId);
    if (conv) {
      conv.isOnline = Boolean(isOnline);
      if (hasPresence) conv.presence = presence;
      if (hasActivity) conv.activity = activity || null;
      if (lastSeenAt) conv.lastSeenAt = lastSeenAt;
    }

    const searchEntry = dmGlobalUserResults.find((u) => u && u.userId === userId);
    if (searchEntry) {
      searchEntry.isOnline = Boolean(isOnline);
      if (hasPresence) searchEntry.presence = presence;
      if (hasActivity) searchEntry.activity = activity || null;
    }

    // Sidebar list rows no longer display presence lines, so skip full-list re-renders on status events.

    if (dmActiveFriend && !dmActiveFriend.isSavedMessages && dmActiveFriend.friendId === userId) {
      dmActiveFriend.isOnline = Boolean(isOnline);
      if (hasPresence) dmActiveFriend.presence = presence;
      if (hasActivity) dmActiveFriend.activity = activity || null;
      if (lastSeenAt) dmActiveFriend.lastSeenAt = lastSeenAt;
      renderDmHeader();
      if (socialUserInfoModal && !socialUserInfoModal.hidden) {
        renderSocialUserInfoCard();
      }
      if (socialFriendProfileModal && !socialFriendProfileModal.hidden) {
        renderSocialFriendProfileCard();
      }
    }

    if (profileViewTargetUser && profileViewTargetUser.userId === userId) {
      profileViewTargetUser.isOnline = Boolean(isOnline);
      if (hasPresence) profileViewTargetUser.presence = presence;
      if (hasActivity) profileViewTargetUser.activity = activity || null;
      if (profileViewModal?.classList.contains("active")) {
        populateProfileViewModal();
      }
    }
  }

  socket.on("user-status-updated", handleIncomingUserStatusUpdate);
  socket.on("user-presence-updated", handleIncomingUserStatusUpdate);

  socket.on("friend-removed", ({ friendId } = {}) => {
    if (!friendId) return;
    if (dmCallPeerId === friendId) endDmVoiceCall(false);
    dmConversations = dmConversations.filter((c) => c.friendId !== friendId);
    renderDmConversationList();
    if (isViewingDmConversation(friendId)) {
      closeSocialUserInfoModal();
      navigateTo("/social", true);
    }
    if (isViewingRoomSocialFriend(friendId)) {
      returnToRoomSocialList();
    }
  });

  socket.on("dm-user-typing", ({ senderId } = {}) => {
    if (!senderId || !isViewingDmConversation(senderId)) return;
    dmTypingUserId = senderId;
    renderDmHeader();
    clearTimeout(dmTypingClearTimer);
    dmTypingClearTimer = setTimeout(() => {
      dmTypingUserId = null;
      renderDmHeader();
    }, 2500);
  });

  socket.on("dm-user-stop-typing", ({ senderId } = {}) => {
    if (senderId && dmTypingUserId === senderId) {
      dmTypingUserId = null;
      clearTimeout(dmTypingClearTimer);
      renderDmHeader();
    }
  });

  socket.on("dm-call-offer", async ({ fromUserId, fromName, fromProfilePic, offer, withVideo, renegotiate } = {}) => {
    if (!fromUserId || !offer) return;
    if (renegotiate && dmCallPc && dmCallPeerId === fromUserId) {
      try {
        await dmCallPc.setRemoteDescription(new RTCSessionDescription(offer));
        const answer = await dmCallPc.createAnswer();
        await dmCallPc.setLocalDescription(answer);
        if (withVideo) dmCallRemoteHasVideo = true;
        socket.emit("dm-call-answer", {
          toUserId: dmCallPeerId,
          answer: dmCallPc.localDescription,
          withVideo: Boolean(withVideo),
        });
        updateDmCallBanner();
      } catch (_) {}
      return;
    }
    if (dmCallPc) {
      socket.emit("dm-call-decline", { toUserId: fromUserId });
      return;
    }
    dmIncomingOffer = { fromUserId, fromName, fromProfilePic, offer, withVideo: Boolean(withVideo) };
    dmPendingIce = [];
    if (dmIncomingCallName) dmIncomingCallName.textContent = fromName || "Friend";
    if (dmIncomingCallSub) {
      dmIncomingCallSub.textContent = withVideo ? "Incoming video call..." : "Incoming voice call...";
    }
    if (dmIncomingCallAvatar) {
      dmIncomingCallAvatar.src = resolveAssetSrc(fromProfilePic, "img/dev.jpg");
    }
    if (dmIncomingCallBanner) dmIncomingCallBanner.hidden = false;
    if (
      !isDmFriendMuted(fromUserId) &&
      !isDndActive() &&
      appSettings.incomingCallSound &&
      !appSettings.muteAllSounds
    ) {
      playNotificationSound("call");
    }
  });

  socket.on("dm-call-answer", async ({ fromUserId, answer, withVideo } = {}) => {
    if (!dmCallPc || dmCallPeerId !== fromUserId || !answer) return;
    try {
      await dmCallPc.setRemoteDescription(new RTCSessionDescription(answer));
      while (dmPendingIce.length > 0) {
        await dmCallPc.addIceCandidate(new RTCIceCandidate(dmPendingIce.shift())).catch(() => {});
      }
      if (withVideo) dmCallRemoteHasVideo = true;
      startDmCallTimer();
      updateDmCallBanner(`Connected with ${dmCallPeerName}`);
    } catch (_) {}
  });

  socket.on("dm-call-video-state", ({ fromUserId, videoActive } = {}) => {
    if (!dmCallPc || dmCallPeerId !== fromUserId) return;
    dmCallRemoteHasVideo = Boolean(videoActive);
    updateDmCallBanner();
  });

  socket.on("dm-call-ice", async ({ fromUserId, candidate } = {}) => {
    if (!candidate) return;
    if (dmCallPc && dmCallPeerId === fromUserId && dmCallPc.remoteDescription?.type) {
      await dmCallPc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
    } else if (
      (dmCallPeerId === fromUserId || dmIncomingOffer?.fromUserId === fromUserId)
    ) {
      dmPendingIce.push(candidate);
    }
  });

  socket.on("dm-call-end", ({ fromUserId } = {}) => {
    if (dmIncomingOffer?.fromUserId === fromUserId) hideIncomingDmCallBanner();
    if (dmCallPeerId === fromUserId) {
      endDmVoiceCall(false);
      showGlobalToast("Call ended.");
    }
  });

  socket.on("dm-call-decline", ({ fromUserId } = {}) => {
    if (dmCallPeerId === fromUserId) {
      endDmVoiceCall(false);
      showGlobalToast("Call declined.");
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (activeSocialView && activeDmFriendId && activeDmFriendId !== "saved") {
      socket.emit("dm-mark-read", { friendId: activeDmFriendId });
    } else if (
      roomSocialPopup &&
      !roomSocialPopup.hidden &&
      roomSocialFriendId &&
      roomSocialFriendId !== "saved"
    ) {
      socket.emit("dm-mark-read", { friendId: roomSocialFriendId });
    }
  });

  const handleRoute = syncViewToPath;
  window.handleRoute = handleRoute;

  function setAuthPendingState(isPending) {
    if (isPending) {
      document.body?.classList.add("auth-pending");
      document.body?.setAttribute("data-auth-checking", "true");
      const currentPath = normalizeRoutePath(window.location.pathname).toLowerCase();
      if (currentPath === "/social" || currentPath.startsWith("/social/")) {
        document.body?.setAttribute("data-pending-route", "social");
        document.body?.classList.add("auth-protected-route");
      } else if (
        currentPath === "/account" ||
        currentPath === "/settings" ||
        currentPath.startsWith("/room/")
      ) {
        document.body?.classList.add("auth-protected-route");
      }
    } else {
      document.body?.classList.remove("auth-pending");
      document.body?.classList.remove("auth-protected-route");
      document.body?.removeAttribute("data-auth-checking");
      document.body?.removeAttribute("data-pending-route");
    }
  }

  window.addEventListener("popstate", () => {
    handleRoute(window.location.pathname, { fromPopState: true });
  });

  async function verifyInitialAuthAndRoute() {
    const savedView = readSavedViewState();
    setAuthPendingState(true);
    initialAuthCheckInFlight = true;
    try {
      const checkPromise = syncCurrentUserFromServer({ clearOnUnauthorized: true });
      proxySessionReadyPromise = checkPromise;
      const isAuthenticated = await checkPromise;
      if (!isAuthenticated && proxySessionReadyPromise === checkPromise) {
        proxySessionReadyPromise = null;
      }
    } finally {
      initialAuthCheckInFlight = false;
      setAuthPendingState(false);
      if (currentUser) {
        loginSection?.classList.remove("active");
        const initialPath = normalizeRoutePath(window.location.pathname);
        if (openedSettingsFromSpotifyCallback) {
          await navigateTo("/settings", true, { settingsTab: "connections" });
        } else {
          let targetPath = window.location.pathname;
          if (
            initialPath === "/" &&
            savedView?.path &&
            savedView.path !== "/" &&
            /^\/(?:social(?:\/[^/]+)?|account|settings|room\/\d{6})$/.test(savedView.path)
          ) {
            targetPath = savedView.path;
            window.history.replaceState({}, "", targetPath);
          }
          const normalizedTarget = normalizeRoutePath(targetPath);
          const roomMatch = normalizedTarget.match(/^\/room\/(\d{6})$/);
          if (roomMatch && savedView?.roomCode === roomMatch[1]) {
            restoredRoomSnapshot = savedView;
          }
          const restoreSettingsTab =
            normalizedTarget === "/settings" && savedView?.activeSettingsTab
              ? savedView.activeSettingsTab
              : null;
          await handleRoute(targetPath);
          if (restoreSettingsTab && settingsModal?.classList.contains("active")) {
            switchSettingsTab(restoreSettingsTab);
            if (
              savedView?.settingsDetailOpen &&
              window.matchMedia("(max-width: 600px)").matches
            ) {
              settingsModalShell?.classList.add("is-detail-open");
            }
          }
        }
      } else {
        const currentPath = normalizeRoutePath(window.location.pathname);
        const isProtected =
          currentPath === "/account" ||
          currentPath === "/settings" ||
          currentPath.startsWith("/room/") ||
          currentPath === "/social" ||
          currentPath.startsWith("/social/");
        if (isProtected) {
          await handleRoute(window.location.pathname);
        } else {
          if (sectionSocial) sectionSocial.style.display = "none";
          if (section2) section2.style.display = "none";
          if (section1) section1.style.display = "block";
          loginSection?.classList.add("active");
          updateMobileBottomNav();
        }
      }
      restoredRoomSnapshot = null;
      isRestoringViewState = false;
      saveViewState();
    }
  }

  // =========================================================================
  // ROOM HUB / LOUNGE CONTROLLER (Default Room Entry, Drawers, Web Audio)
  // =========================================================================
  const hubNowPlayingPill = document.getElementById("hub-now-playing-pill");
  const hubNpTitle = document.getElementById("hub-np-title");
  const hubDiCollapsedTitle = document.getElementById("hub-di-collapsed-title");
  const hubDiCollapsed = document.getElementById("hub-di-collapsed");
  const hubDiExpanded = document.getElementById("hub-di-expanded");
  const hubDiMiniCover = document.getElementById("hub-di-mini-cover");
  const hubDiMiniFallback = document.getElementById("hub-di-mini-fallback");
  const hubDiSourceDots = document.getElementById("hub-di-source-dots");
  const hubDiSourceBadgeImg = document.getElementById("hub-di-source-badge-img");
  const hubDiSourceBadgeSvg = document.getElementById("hub-di-source-badge-svg");
  const hubDiTitleViewport = document.getElementById("hub-di-title-viewport");
  const hubDiHeadSub = document.getElementById("hub-di-head-sub");
  const hubDiArtist = document.getElementById("hub-di-artist");
  const hubDiAlbum = document.getElementById("hub-di-album");
  const hubDiSourceLine = document.getElementById("hub-di-source-line");
  const hubDiProgressRow = document.getElementById("hub-di-progress-row");
  const hubDiTimeElapsed = document.getElementById("hub-di-time-elapsed");
  const hubDiTimeRemaining = document.getElementById("hub-di-time-remaining");
  const hubDiAmbientBar = document.getElementById("hub-di-ambient-bar");
  const hubDiSeek = document.getElementById("hub-di-seek");
  const hubDiPrevBtn = document.getElementById("hub-di-prev-btn");
  const hubDiPlayBtn = document.getElementById("hub-di-play-btn");
  const hubDiNextBtn = document.getElementById("hub-di-next-btn");
  const hubReturnBtn = document.getElementById("hub-return-btn");
  const roomHubEl = document.getElementById("room-hub");
  const roomHubBgEl = document.getElementById("room-hub-bg");
  const hubCenterTasksEl = document.getElementById("hub-center-tasks");
  const hubCenterRoomName = document.getElementById("hub-center-room-name");
  const hubCenterRoomDesc = document.getElementById("hub-center-room-desc");
  const hubCenterTasksCount = document.getElementById("hub-center-tasks-count");
  const hubCenterTasksList = document.getElementById("hub-center-tasks-list");
  const hubCenterTasksEmpty = document.getElementById("hub-center-tasks-empty");
  const roomHubStudyHook = document.getElementById("room-hub-study-hook");

  const hubCenterTasksCloseBtn = document.getElementById("hub-center-tasks-close-btn");
  const hubChatCloseBtn = document.getElementById("hub-chat-close-btn");
  const hubDrawerAudio = document.getElementById("hub-drawer-audio");
  const hubDrawerCall = document.getElementById("hub-drawer-call");
  const hubDrawerSettings = document.getElementById("hub-drawer-settings");
  const hubDrawerTasks = document.getElementById("hub-drawer-tasks");
  const hubDrawerReports = document.getElementById("hub-drawer-reports");
  const hubReportsStreakPill = document.getElementById("hub-reports-streak-pill");
  const hubReportsStreakCount = document.getElementById("hub-reports-streak-count");
  const hubReportsTabs = document.getElementById("hub-reports-tabs");
  const hubReportsPanel = document.getElementById("hub-reports-panel");
  const hubReportsViewingChip = document.getElementById("hub-reports-viewing-chip");
  const hubReportsCalCard = document.getElementById("hub-reports-cal-card");
  const hubReportsPrevBtn = document.getElementById("hub-reports-prev-btn");
  const hubReportsNextBtn = document.getElementById("hub-reports-next-btn");
  const hubReportsCalLabel = document.getElementById("hub-reports-cal-label");
  const hubReportsCalGrid = document.getElementById("hub-reports-cal-grid");
  const hubReportsWeekChartCard = document.getElementById("hub-reports-week-chart-card");
  const hubReportsWeekChartLabel = document.getElementById("hub-reports-week-chart-label");
  const hubReportsWeekBars = document.getElementById("hub-reports-week-bars");
  const hubReportsWeekPrevBtn = document.getElementById("hub-reports-week-prev-btn");
  const hubReportsWeekNextBtn = document.getElementById("hub-reports-week-next-btn");
  const hubReportsMonthChartCard = document.getElementById("hub-reports-month-chart-card");
  const hubReportsMonthChartLabel = document.getElementById("hub-reports-month-chart-label");
  const hubReportsMonthBars = document.getElementById("hub-reports-month-bars");
  const hubReportsMonthPrevBtn = document.getElementById("hub-reports-month-prev-btn");
  const hubReportsMonthNextBtn = document.getElementById("hub-reports-month-next-btn");
  const hubReportsMembersCount = document.getElementById("hub-reports-members-count");
  const hubReportsMembers = document.getElementById("hub-reports-members");
  const hubLeftDrawers = {
    audio: hubDrawerAudio,
    call: hubDrawerCall,
    settings: hubDrawerSettings,
    tasks: hubDrawerTasks,
    reports: hubDrawerReports,
  };

  const hubAudioList = document.getElementById("hub-audio-list");
  const hubAudioStatus = document.getElementById("hub-audio-status");
  const hubAudioStopAllBtn = document.getElementById("hub-audio-stop-all-btn");

  const hubCallStage = document.getElementById("hub-call-stage");
  const hubCallStatus = document.getElementById("hub-call-status");
  const hubCallMicBtn = document.getElementById("hub-call-mic-btn");
  const hubCallCamBtn = document.getElementById("hub-call-cam-btn");
  const hubCallScreenBtn = document.getElementById("hub-call-screen-btn");
  const hubCallEndBtn = document.getElementById("hub-call-end-btn");

  const hubSettingsLockBtn = document.getElementById("hub-settings-lock-btn");
  const hubSettingsNameInput = document.getElementById("hub-settings-name-input");
  const hubSettingsNameHint = document.getElementById("hub-settings-name-hint");
  const hubSettingsDescInput = document.getElementById("hub-settings-desc-input");
  const hubBgPresetsEl = document.getElementById("hub-bg-presets");
  const hubSettingsBgUrl = document.getElementById("hub-settings-bg-url");
  const hubSettingsBgApplyBtn = document.getElementById("hub-settings-bg-apply-btn");
  const hubSettingsBgFile = document.getElementById("hub-settings-bg-file");
  const hubSettingsBgUploadBtn = document.getElementById("hub-settings-bg-upload-btn");
  const hubSettingsBgResetBtn = document.getElementById("hub-settings-bg-reset-btn");
  const hubSettingsSaveBtn = document.getElementById("hub-settings-save-btn");
  const hubSettingsFeedback = document.getElementById("hub-settings-feedback");

  const hubTaskAddForm = document.getElementById("hub-task-add-form");
  const hubTaskTextInput = document.getElementById("hub-task-text-input");
  const hubTaskTagBtn = document.getElementById("hub-task-tag-btn");
  const hubTaskTagDot = document.getElementById("hub-task-tag-dot");
  const hubTaskTagLabel = document.getElementById("hub-task-tag-label");
  const hubTaskTagClear = document.getElementById("hub-task-tag-clear");
  const hubTaskTagPopover = document.getElementById("hub-task-tag-popover");
  const hubTaskTagInput = document.getElementById("hub-task-tag-input");
  const hubTaskManageList = document.getElementById("hub-task-manage-list");

  const hubSoundPopover = document.getElementById("hub-sound-popover");
  const hubSoundPct = document.getElementById("hub-sound-pct");
  const hubSoundSlider = document.getElementById("hub-sound-slider");
  const hubSoundMuteBtn = document.getElementById("hub-sound-mute-btn");

  const hubDockTasksBtn = document.getElementById("hub-dock-tasks-btn");
  const hubDockClock = document.getElementById("hub-dock-clock");
  const hubDockFullscreenBtn = document.getElementById("hub-dock-fullscreen-btn");
  const hubDockAudioBtn = document.getElementById("hub-dock-audio-btn");
  const hubDockSoundBtn = document.getElementById("hub-dock-sound-btn");
  const hubDockCallBtn = document.getElementById("hub-dock-call-btn");
  const hubDockWatchBtn = document.getElementById("hub-dock-watch-btn");
  const hubDockStudyBtn = document.getElementById("hub-dock-study-btn");
  const hubDockChatBtn = document.getElementById("hub-dock-chat-btn");
  const hubChatUnreadBadge = document.getElementById("hub-chat-unread-badge");
  const hubDockSettingsBtn = document.getElementById("hub-dock-settings-btn");

  const HUB_BG_PRESETS = {
    "preset:midnight": "radial-gradient(circle at 20% 20%, #1d2754 0%, #090c1a 60%, #05060c 100%)",
    "preset:nebula": "radial-gradient(circle at 80% 15%, #3a236b 0%, #16183a 55%, #070812 100%)",
    "preset:aurora": "radial-gradient(circle at 25% 80%, #123e4f 0%, #131c3c 55%, #060913 100%)",
    "preset:ember": "radial-gradient(circle at 75% 75%, #4a2232 0%, #1a152d 55%, #08070f 100%)",
    "preset:deep-sea": "radial-gradient(circle at 50% 10%, #152b54 0%, #0b1630 60%, #050914 100%)",
    "preset:velvet": "radial-gradient(circle at 20% 80%, #2f1f4c 0%, #121528 58%, #06060e 100%)",
  };

  const HUB_AMBIENT_SOUNDS = [
    { id: "rain", title: "Soft Rain", desc: "Gentle steady rainfall", defaultVol: 0.55 },
    { id: "brown", title: "Brown Noise", desc: "Deep warm focus hum", defaultVol: 0.5 },
    { id: "lofi", title: "Lo-Fi Night", desc: "Soft chord pad & warmth", defaultVol: 0.42 },
    { id: "fireplace", title: "Fireplace", desc: "Cozy hearth crackle", defaultVol: 0.48 },
    { id: "cafe", title: "Cafe Hum", desc: "Distant ambient murmur", defaultVol: 0.4 },
    { id: "ocean", title: "Ocean Waves", desc: "Rolling night surf", defaultVol: 0.52 },
  ];

  let hubActiveLeftDrawer = null;
  let hubIsChatOpen = false;
  let hubIsStudyOpen = false;
  let hubChatUnreadCount = 0;
  let hubClockTimer = null;
  let hubMasterVolume = 0.7;
  let hubIsMuted = false;
  let hubSelectedBg = "";
  let hubFeedbackTimer = null;
  let hubTasks = [];
  let hubEditingTaskId = null;
  let hubCenterTasksDismissed = false;
  let hubLastFocusedPanel = null;
  const compactHubMql = window.matchMedia ? window.matchMedia("(max-width: 1024px)") : null;
  let wasCompactHubViewport = compactHubMql ? compactHubMql.matches : window.innerWidth <= 1024;
  const compactMovieOnlyMql = window.matchMedia ? window.matchMedia("(max-width: 424.98px)") : null;

  function isCompactMovieOnlyViewport() {
    return compactMovieOnlyMql ? Boolean(compactMovieOnlyMql.matches) : window.innerWidth < 425;
  }

  function isCompactHubViewport() {
    return compactHubMql ? Boolean(compactHubMql.matches) : window.innerWidth <= 1024;
  }

  function updateHubCenterTasksVisibility() {
    if (!hubCenterTasksEl) return;
    if (isCompactHubViewport()) {
      const anyPanelOpen = Boolean(hubIsStudyOpen || hubActiveLeftDrawer || hubIsChatOpen);
      hubCenterTasksEl.hidden = anyPanelOpen || hubCenterTasksDismissed;
    } else {
      hubCenterTasksEl.hidden = hubIsStudyOpen || hubCenterTasksDismissed;
    }
  }

  // Web Audio API State
  let hubAudioCtx = null;
  let hubMasterGain = null;
  const hubSoundNodes = new Map();
  const hubSoundVolumes = new Map(HUB_AMBIENT_SOUNDS.map((s) => [s.id, s.defaultVol]));

  // Screen Share State (reuses localStream & roomPeerConnections)
  let hubScreenStream = null;
  let hubIsScreenSharing = false;
  let hubPreShareCamTrack = null;

  function isHubModeActive() {
    return Boolean(section2?.classList.contains("hub-mode"));
  }

  function updateHubClock() {
    if (typeof checkStudyMidnightRollover === "function") {
      checkStudyMidnightRollover();
    }
    if (!hubDockClock) return;
    const now = new Date();
    const nextTime = now.toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
    if (hubDockClock.textContent !== nextTime) {
      hubDockClock.textContent = nextTime;
    }
  }

  function startHubClock() {
    stopHubClock();
    updateHubClock();
    const now = new Date();
    const msToNextMin = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 50;
    hubClockTimer = setTimeout(() => {
      updateHubClock();
      hubClockTimer = setInterval(updateHubClock, 60 * 1000);
    }, Math.max(500, msToNextMin));
  }

  function stopHubClock() {
    clearTimeout(hubClockTimer);
    clearInterval(hubClockTimer);
    hubClockTimer = null;
  }

  function ensureHubAudioGraph() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!hubAudioCtx) {
      hubAudioCtx = new AudioCtx();
      hubMasterGain = hubAudioCtx.createGain();
      hubMasterGain.gain.value = hubIsMuted ? 0 : hubMasterVolume;
      hubMasterGain.connect(hubAudioCtx.destination);
    }
    if (hubAudioCtx.state === "suspended") {
      hubAudioCtx.resume().catch(() => {});
    }
    return hubAudioCtx;
  }

  function createNoiseBuffer(ctx, type = "pink", seconds = 3) {
    const length = Math.max(ctx.sampleRate, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    if (type === "brown") {
      let lastOut = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        data[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = data[i];
        data[i] *= 3.1;
      }
    } else if (type === "crackle") {
      for (let i = 0; i < length; i++) {
        const r = Math.random();
        data[i] = r > 0.9965 ? (Math.random() * 2 - 1) * 0.9 : (Math.random() * 2 - 1) * 0.02;
      }
    } else {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.09;
        b6 = white * 0.115926;
      }
    }
    return buffer;
  }

  function startHubAmbientSound(soundId) {
    const ctx = ensureHubAudioGraph();
    if (!ctx || !hubMasterGain || hubSoundNodes.has(soundId)) return;

    const gain = ctx.createGain();
    const vol = hubSoundVolumes.get(soundId) ?? 0.5;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(vol, ctx.currentTime + 0.35);
    gain.connect(hubMasterGain);

    const sources = [];
    const cleanupFns = [];

    const addLoop = (bufType, filterCfg = null) => {
      const src = ctx.createBufferSource();
      src.buffer = createNoiseBuffer(ctx, bufType, bufType === "crackle" ? 2.5 : 4);
      src.loop = true;
      let node = src;
      if (filterCfg) {
        const f = ctx.createBiquadFilter();
        f.type = filterCfg.type;
        f.frequency.value = filterCfg.freq;
        if (filterCfg.q) f.Q.value = filterCfg.q;
        node.connect(f);
        node = f;
      }
      node.connect(gain);
      src.start();
      sources.push(src);
      return node;
    };

    if (soundId === "rain") {
      addLoop("pink", { type: "bandpass", freq: 1150, q: 0.45 });
      addLoop("brown", { type: "lowpass", freq: 380 });
    } else if (soundId === "brown") {
      addLoop("brown", { type: "lowpass", freq: 290 });
    } else if (soundId === "fireplace") {
      addLoop("brown", { type: "lowpass", freq: 220 });
      const crackleFilter = ctx.createBiquadFilter();
      crackleFilter.type = "highpass";
      crackleFilter.frequency.value = 1800;
      const crackleGain = ctx.createGain();
      crackleGain.gain.value = 0.28;
      const crackleSrc = ctx.createBufferSource();
      crackleSrc.buffer = createNoiseBuffer(ctx, "crackle", 2.5);
      crackleSrc.loop = true;
      crackleSrc.connect(crackleFilter);
      crackleFilter.connect(crackleGain);
      crackleGain.connect(gain);
      crackleSrc.start();
      sources.push(crackleSrc);
    } else if (soundId === "cafe") {
      addLoop("pink", { type: "bandpass", freq: 520, q: 0.7 });
      addLoop("brown", { type: "lowpass", freq: 190 });
    } else if (soundId === "ocean") {
      const src = ctx.createBufferSource();
      src.buffer = createNoiseBuffer(ctx, "pink", 5);
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 460;
      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.13;
      const lfoAmp = ctx.createGain();
      lfoAmp.gain.value = 260;
      lfo.connect(lfoAmp);
      lfoAmp.connect(filter.frequency);
      src.connect(filter);
      filter.connect(gain);
      src.start();
      lfo.start();
      sources.push(src, lfo);
    } else if (soundId === "lofi") {
      // Soft ambient warm chord pad + gentle vinyl hiss
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 620;
      lp.connect(gain);
      [174.61, 220.0, 261.63, 329.63].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx % 2 === 0 ? "sine" : "triangle";
        osc.frequency.value = freq;
        const oscGain = ctx.createGain();
        oscGain.gain.value = 0.055;
        osc.connect(oscGain);
        oscGain.connect(lp);
        osc.start();
        sources.push(osc);
      });
      const crackleSrc = ctx.createBufferSource();
      crackleSrc.buffer = createNoiseBuffer(ctx, "crackle", 3);
      crackleSrc.loop = true;
      const cg = ctx.createGain();
      cg.gain.value = 0.05;
      crackleSrc.connect(cg);
      cg.connect(gain);
      crackleSrc.start();
      sources.push(crackleSrc);
    }

    hubSoundNodes.set(soundId, { gain, sources, cleanupFns });
    if (!diSuspendingAmbient) diPausedAmbientIds = [];
    renderHubAudioList();
    updateHubNowPlayingPill();
  }

  function stopHubAmbientSound(soundId) {
    const entry = hubSoundNodes.get(soundId);
    if (!entry) return;
    hubSoundNodes.delete(soundId);
    if (!diSuspendingAmbient && hubSoundNodes.size === 0) {
      diPausedAmbientIds = [];
    }
    try {
      const now = hubAudioCtx?.currentTime || 0;
      entry.gain.gain.cancelScheduledValues(now);
      entry.gain.gain.setTargetAtTime(0.0001, now, 0.06);
    } catch (_) {}
    setTimeout(() => {
      entry.sources.forEach((s) => {
        try { s.stop(); } catch (_) {}
        try { s.disconnect(); } catch (_) {}
      });
      try { entry.gain.disconnect(); } catch (_) {}
      entry.cleanupFns.forEach((fn) => { try { fn(); } catch (_) {} });
    }, 180);
    renderHubAudioList();
    updateHubNowPlayingPill();
  }

  function stopAllHubAmbientSounds() {
    if (!diSuspendingAmbient) diPausedAmbientIds = [];
    Array.from(hubSoundNodes.keys()).forEach((id) => stopHubAmbientSound(id));
  }

  function renderHubAudioList() {
    if (!hubAudioList) return;
    const activeCount = hubSoundNodes.size;
    if (hubAudioStatus) {
      hubAudioStatus.textContent =
        activeCount > 0 ? `${activeCount} sound${activeCount === 1 ? "" : "s"} active` : "Mix offline-ready ambience";
    }
    if (hubAudioStopAllBtn) {
      hubAudioStopAllBtn.hidden = activeCount === 0;
    }
    hubDockAudioBtn?.classList.toggle("is-active", hubActiveLeftDrawer === "audio" || activeCount > 0);
    hubAudioList.innerHTML = HUB_AMBIENT_SOUNDS.map((sound) => {
      const playing = hubSoundNodes.has(sound.id);
      const pct = Math.round((hubSoundVolumes.get(sound.id) ?? sound.defaultVol) * 100);
      const iconSvg = playing
        ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect></svg>'
        : '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><polygon points="8,5.5 19,12 8,18.5"></polygon></svg>';
      return `
        <div class="hub-audio-card${playing ? " is-playing" : ""}" data-hub-sound-id="${sound.id}">
          <div class="hub-audio-card-top">
            <button type="button" class="hub-audio-play-btn" data-hub-sound-toggle="${sound.id}" aria-label="${playing ? "Pause" : "Play"} ${escapeHtml(sound.title)}">${iconSvg}</button>
            <div class="hub-audio-meta">
              <span class="hub-audio-title">${escapeHtml(sound.title)}</span>
              <span class="hub-audio-sub">${escapeHtml(sound.desc)}</span>
            </div>
          </div>
          <input type="range" class="hub-audio-slider" min="0" max="100" value="${pct}" data-hub-sound-vol="${sound.id}" aria-label="${escapeHtml(sound.title)} volume" />
        </div>
      `;
    }).join("");
  }

  // =========================================================================
  // DYNAMIC ISLAND NOW PLAYING ENGINE + UNIVERSAL MEDIA BRIDGE
  // =========================================================================
  const DI_DEFAULT_PALETTE = {
    accent: "#a498ff",
    accentRgb: "164, 152, 255",
    tintRgb: "28, 30, 42",
  };
  const DI_AMBIENT_PALETTES = {
    rain: { accent: "#88b8f0", accentRgb: "136, 184, 240", tintRgb: "30, 50, 78" },
    brown: { accent: "#d8aa7c", accentRgb: "216, 170, 124", tintRgb: "64, 46, 34" },
    lofi: { accent: "#b09cff", accentRgb: "176, 156, 255", tintRgb: "44, 38, 82" },
    fireplace: { accent: "#ef9e74", accentRgb: "239, 158, 116", tintRgb: "74, 40, 32" },
    cafe: { accent: "#d4af88", accentRgb: "212, 175, 136", tintRgb: "62, 48, 36" },
    ocean: { accent: "#6cd2de", accentRgb: "108, 210, 222", tintRgb: "24, 58, 72" },
  };
  const DI_EXTERNAL_IDLE_CLEAR_MS = 18000;
  const DI_HOVER_OPEN_DELAY_MS = 90;
  const DI_HOVER_CLOSE_DELAY_MS = 140;
  const DI_HIDE_TRANSITION_MS = 280;
  const DI_PREVIEW_SOURCE_ID = "preview-spotify";
  const DI_AMBIENT_SOURCE_ID = "internal:study-noise";
  const DI_ROOM_SOURCE_ID = "internal:room-media";
  const DI_PREVIEW_COVER_DATA_URI =
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
        <defs>
          <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#2c2459"/>
            <stop offset="48%" stop-color="#1d3557"/>
            <stop offset="100%" stop-color="#0f172a"/>
          </linearGradient>
          <radialGradient id="orb1" cx="0.28" cy="0.28" r="0.58">
            <stop offset="0%" stop-color="#8b7cf6" stop-opacity="0.92"/>
            <stop offset="100%" stop-color="#8b7cf6" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="orb2" cx="0.78" cy="0.72" r="0.55">
            <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.62"/>
            <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect width="256" height="256" fill="url(#bg)"/>
        <rect width="256" height="256" fill="url(#orb1)"/>
        <rect width="256" height="256" fill="url(#orb2)"/>
        <circle cx="128" cy="128" r="64" fill="rgba(255,255,255,0.08)"/>
        <circle cx="128" cy="128" r="36" fill="rgba(16,22,47,0.42)"/>
        <circle cx="128" cy="128" r="10" fill="rgba(255,255,255,0.72)"/>
      </svg>`
    );

  const diExternalSources = new Map();
  const diExternalAnchors = new Map();
  const diExternalIdleTimers = new Map();
  const diPaletteCache = new Map();
  const diHoverCapable =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(hover: hover) and (pointer: fine)")
      : { matches: false };
  const diMeasureCanvas = document.createElement("canvas");
  const diMeasureCtx = diMeasureCanvas.getContext ? diMeasureCanvas.getContext("2d") : null;

  let diActiveSourceId = null;
  let diManualSourceId = null;
  let diIsExpanded = false;
  let diPinnedOpen = false;
  let diSuppressHoverUntilLeave = false;
  let diIsScrubbing = false;
  let diSuspendingAmbient = false;
  let diPausedAmbientIds = [];
  let diRoomPausedViaIsland = false;
  let diHoverOpenTimer = null;
  let diHoverCloseTimer = null;
  let diHideTimer = null;
  let diTickTimer = null;
  let diLastTickAt = 0;
  let diColorReqToken = 0;
  let diCurrentCoverKey = "";
  let diCurrentBadgeKey = "";
  let diCurrentMetaKey = "";
  let diLastRenderedTitle = "";
  let diLastSourcesSig = "";
  let diLastElapsedText = "";
  let diLastRemainingText = "";
  let diLastProgressPct = "";
  let diLastSeekMax = NaN;
  let diLastSeekVal = NaN;
  let diLastAmbientMode = null;

  function getDiTrackKey(sourceId, title, duration = 0) {
    return `${String(sourceId || "")}|${String(title || "").trim().toLowerCase()}|${Math.max(0, Math.round(Number(duration) || 0))}`;
  }

  function getDiProjectedPosition(anchor, nowMs = Date.now()) {
    if (!anchor) return 0;
    const dur = Number(anchor.duration) || 0;
    const base = Number.isFinite(Number(anchor.baseTime)) ? Math.max(0, Number(anchor.baseTime)) : 0;
    if (!anchor.isPlaying) {
      return dur > 0 ? clampNumber(base, 0, dur) : base;
    }
    const elapsedSec = Math.max(0, (nowMs - (Number(anchor.anchorAtMs) || nowMs)) / 1000);
    const projected = base + elapsedSec;
    return dur > 0 ? clampNumber(projected, 0, dur) : projected;
  }

  function sanitizeDiImageUrl(rawUrl) {
    const val = String(rawUrl || "").trim();
    if (!val) return "";
    if (/^data:image\/(png|jpe?g|webp|gif|svg\+xml|avif);base64,/i.test(val)) return val;
    if (/^data:image\/svg\+xml;charset=utf-8,/i.test(val)) return val;
    if (val.startsWith("/") && !val.startsWith("//")) return val;
    try {
      const parsed = new URL(val, window.location.origin);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
    } catch (_) {}
    return "";
  }

  function formatDiTime(rawSeconds) {
    const total = Math.max(0, Math.floor(Number(rawSeconds) || 0));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    return `${mins}:${String(secs).padStart(2, "0")}`;
  }

  function clampNumber(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function rgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      h /= 6;
    }
    return { h, s, l };
  }

  function hslToRgbTuple(h, s, l) {
    const hue2rgb = (p, q, t) => {
      let tn = t;
      if (tn < 0) tn += 1;
      if (tn > 1) tn -= 1;
      if (tn < 1 / 6) return p + (q - p) * 6 * tn;
      if (tn < 1 / 2) return q;
      if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
      return p;
    };
    let r;
    let g;
    let b;
    if (s === 0) {
      r = l;
      g = l;
      b = l;
    } else {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r = hue2rgb(p, q, h + 1 / 3);
      g = hue2rgb(p, q, h);
      b = hue2rgb(p, q, h - 1 / 3);
    }
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }

  function rgbTupleToHex(r, g, b) {
    const toHex = (n) => clampNumber(Math.round(n), 0, 255).toString(16).padStart(2, "0");
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  function parseRgbColorString(raw) {
    if (typeof raw !== "string") return null;
    const s = raw.trim();
    if (!s) return null;
    const hexMatch = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hexMatch) {
      const h = hexMatch[1];
      if (h.length === 3) {
        return [
          parseInt(h[0] + h[0], 16),
          parseInt(h[1] + h[1], 16),
          parseInt(h[2] + h[2], 16),
        ];
      }
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
      ];
    }
    const rgbMatch = s.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
    if (rgbMatch) {
      return [
        clampNumber(Number(rgbMatch[1]), 0, 255),
        clampNumber(Number(rgbMatch[2]), 0, 255),
        clampNumber(Number(rgbMatch[3]), 0, 255),
      ];
    }
    const csvMatch = s.match(/^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/);
    if (csvMatch) {
      return [
        clampNumber(Number(csvMatch[1]), 0, 255),
        clampNumber(Number(csvMatch[2]), 0, 255),
        clampNumber(Number(csvMatch[3]), 0, 255),
      ];
    }
    return null;
  }

  function makeVibrantDiPaletteFromHue(hue, avgSat, explicitTintRgb = null) {
    const accentSat = clampNumber(avgSat * 1.18, 0.56, 0.88);
    const accentLight = avgSat < 0.2 ? 0.78 : clampNumber(0.66 + (0.5 - accentSat) * 0.14, 0.64, 0.74);
    const [ar, ag, ab] = hslToRgbTuple(hue, accentSat, accentLight);
    const tintSat = clampNumber(avgSat * 0.82, 0.28, 0.52);
    const [tr, tg, tb] = explicitTintRgb || hslToRgbTuple(hue, tintSat, 0.24);
    return {
      accent: rgbTupleToHex(ar, ag, ab),
      accentRgb: `${ar}, ${ag}, ${ab}`,
      tintRgb: `${tr}, ${tg}, ${tb}`,
    };
  }

  function buildPaletteFromAccentColor(accentColorRaw, tintRgbRaw = null) {
    const rgb = parseRgbColorString(accentColorRaw);
    if (!rgb) return null;
    const { h, s, l } = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    if (s < 0.08 && (l < 0.12 || l > 0.92)) return null;
    const explicitTint = parseRgbColorString(tintRgbRaw);
    if (s < 0.14) {
      return {
        accent: "#d6dcf0",
        accentRgb: "214, 220, 240",
        tintRgb: explicitTint ? explicitTint.join(", ") : "42, 46, 62",
      };
    }
    return makeVibrantDiPaletteFromHue(h, Math.max(s, 0.45), explicitTint);
  }

  function applyDiPalette(palette) {
    if (!hubNowPlayingPill) return;
    const p = palette || DI_DEFAULT_PALETTE;
    const accentRgb = p.accentRgb || DI_DEFAULT_PALETTE.accentRgb;
    const accent = p.accent || DI_DEFAULT_PALETTE.accent;
    const tintRgb = p.tintRgb || DI_DEFAULT_PALETTE.tintRgb;
    hubNowPlayingPill.style.setProperty("--island-accent", accent);
    hubNowPlayingPill.style.setProperty("--island-accent-rgb", accentRgb);
    hubNowPlayingPill.style.setProperty("--island-tint-rgb", tintRgb);
  }

  function buildPaletteFromImageElement(img) {
    try {
      const size = 32;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, size, size);
      const pixels = ctx.getImageData(0, 0, size, size).data;

      const bucketCount = 12;
      const buckets = Array.from({ length: bucketCount }, () => ({
        weight: 0,
        satSum: 0,
        sinSum: 0,
        cosSum: 0,
      }));
      let totalChromaticWeight = 0;

      for (let i = 0; i < pixels.length; i += 4) {
        const a = pixels[i + 3];
        if (a < 180) continue;
        const r = pixels[i];
        const g = pixels[i + 1];
        const b = pixels[i + 2];
        const { h, s, l } = rgbToHsl(r, g, b);
        // Ignore near-black, near-white, and dull gray pixels
        if (l < 0.14 || l > 0.88 || s < 0.16) continue;
        const midWeight = Math.max(0.2, 1 - Math.abs(l - 0.52) * 1.45);
        const w = (s * s * 2.4 + 0.18) * midWeight;
        const bucketIdx = Math.min(bucketCount - 1, Math.floor(h * bucketCount));
        const angle = h * Math.PI * 2;
        buckets[bucketIdx].weight += w;
        buckets[bucketIdx].satSum += s * w;
        buckets[bucketIdx].sinSum += Math.sin(angle) * w;
        buckets[bucketIdx].cosSum += Math.cos(angle) * w;
        totalChromaticWeight += w;
      }

      if (totalChromaticWeight <= 0.8) {
        return {
          accent: "#d6dcf0",
          accentRgb: "214, 220, 240",
          tintRgb: "40, 44, 60",
        };
      }

      let best = buckets[0];
      for (let i = 1; i < buckets.length; i += 1) {
        if (buckets[i].weight > best.weight) best = buckets[i];
      }
      if (!best || best.weight <= 0) return null;

      let hue = Math.atan2(best.sinSum, best.cosSum) / (Math.PI * 2);
      if (hue < 0) hue += 1;
      const avgSat = best.satSum / best.weight;
      return makeVibrantDiPaletteFromHue(hue, avgSat);
    } catch (_) {
      return null;
    }
  }

  function sampleDiCoverPalette(coverUrl, fallbackPalette, explicitAccentPalette = null) {
    const token = ++diColorReqToken;
    const fallback = fallbackPalette || DI_DEFAULT_PALETTE;
    if (explicitAccentPalette) {
      applyDiPalette(explicitAccentPalette);
      return;
    }
    if (!coverUrl) {
      diCurrentCoverKey = "";
      applyDiPalette(fallback);
      return;
    }
    if (diPaletteCache.has(coverUrl)) {
      applyDiPalette(diPaletteCache.get(coverUrl));
      return;
    }
    applyDiPalette(fallback);
    const probe = new Image();
    if (!/^data:/i.test(coverUrl)) {
      probe.crossOrigin = "anonymous";
      probe.referrerPolicy = "no-referrer";
    }
    probe.onload = () => {
      if (token !== diColorReqToken) return;
      const extracted = buildPaletteFromImageElement(probe) || fallback;
      if (diPaletteCache.size >= 64) {
        const firstKey = diPaletteCache.keys().next().value;
        if (firstKey) diPaletteCache.delete(firstKey);
      }
      diPaletteCache.set(coverUrl, extracted);
      applyDiPalette(extracted);
    };
    probe.onerror = () => {
      if (token !== diColorReqToken) return;
      applyDiPalette(fallback);
    };
    probe.src = coverUrl;
  }

  function getDiSourceBadgeSvg(appName, kind) {
    const name = String(appName || "").toLowerCase();
    if (name.includes("spotify")) {
      return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#1DB954"/><path d="M6.7 9.6c3.4-1 7.6-.8 10.6.9M7.4 12.7c2.9-.8 6.4-.6 8.9.8M8.1 15.6c2.3-.6 5-.4 7 .7" fill="none" stroke="#0B110D" stroke-width="1.9" stroke-linecap="round"/></svg>';
    }
    if (name.includes("brave")) {
      return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#2A1412"/><path d="M12 4.3l4.6 1.7 1.3 3.3-1.4 6.2L12 19.7l-4.5-4.2-1.4-6.2L7.4 6 12 4.3z" fill="#FB542B"/><path d="M12 6.8l2.5 1.1-.8 2.1L12 9.4l-1.7.6-.8-2.1L12 6.8zm0 4.6l1.7 1.3-.6 3L12 16.5l-1.1-.8-.6-3L12 11.4z" fill="#FFFFFF"/></svg>';
    }
    if (name.includes("chrome")) {
      return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#111827"/><path d="M12 2.5A9.5 9.5 0 0 1 20.2 7.2H12A4.8 4.8 0 0 0 7.9 9.5L4.6 5.4A9.4 9.4 0 0 1 12 2.5z" fill="#EA4335"/><path d="M4.6 5.4l3.3 4.1A4.8 4.8 0 0 0 12 16.8l-3.9 3.9A9.5 9.5 0 0 1 4.6 5.4z" fill="#34A853"/><path d="M12 7.2h8.2A9.5 9.5 0 0 1 12 21.5c-1.4 0-2.7-.3-3.9-.8l3.9-3.9a4.8 4.8 0 0 0 0-9.6z" fill="#FBBC05"/><circle cx="12" cy="12" r="4.1" fill="#FFFFFF"/><circle cx="12" cy="12" r="3" fill="#4285F4"/></svg>';
    }
    if (name.includes("youtube")) {
      return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#FF0033"/><polygon points="10,8.2 16.5,12 10,15.8" fill="#FFFFFF"/></svg>';
    }
    if (name.includes("soundcloud")) {
      return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#FF5500"/><path d="M6.8 14.8v-2.6m2 2.6v-4.2m2 4.2V9.2m2 5.6V8.5a3 3 0 0 1 2.8 1.9 2.2 2.2 0 0 1 1.9 2.2c0 1.2-1 2.2-2.2 2.2H12.8z" fill="none" stroke="#FFFFFF" stroke-width="1.5" stroke-linecap="round"/></svg>';
    }
    if (name.includes("vimeo")) {
      return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#1AB7EA"/><path d="M16.9 9.5c-.1 1.6-1.2 3.8-3.4 6.5-2.2 2.8-4.1 4.2-5.6 4.2-1 0-1.8-.9-2.4-2.7l-1.3-4.7c-.5-1.8-1-2.7-1.6-2.7-.1 0-.6.3-1.4.8L.3 9.7c.9-.8 1.8-1.6 2.7-2.4 1.2-1 2.1-1.6 2.7-1.7 1.4-.1 2.3.8 2.6 2.8.4 2.2.6 3.5.7 4 .4 1.8.9 2.7 1.4 2.7.4 0 1-.6 1.8-1.9.8-1.3 1.2-2.3 1.3-2.9.1-1.1-.3-1.6-1.3-1.6-.4 0-.9.1-1.4.3.9-3 2.7-4.5 5.2-4.4 1.9.1 2.8 1.3 2.7 3.9z" fill="#FFFFFF" transform="translate(2.5 2.5) scale(0.79)"/></svg>';
    }
    if (name.includes("apple")) {
      return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#FA243C"/><path d="M14.7 6.8v7.6a2.1 2.1 0 1 1-1.4-2V8.6l-4.4 1v5.8a2.1 2.1 0 1 1-1.4-2V8.5l7.2-1.7z" fill="#FFFFFF"/></svg>';
    }
    if (kind === "ambient" || kind === "room" || name.includes("jamming") || name.includes("study noise")) {
      return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#181D3A"/><path d="M3 12C3 10.067 4.567 8.5 6.5 8.5C7.7035 8.5 8.51959 8.9338 9.19914 9.61336C9.9255 10.3397 10.4851 11.3322 11.1258 12.4856L11.1595 12.5462C11.7605 13.6283 12.4431 14.8573 13.3866 15.8009C14.3946 16.8088 15.7035 17.5 17.5 17.5C20.5376 17.5 23 15.0376 23 12C23 8.96243 20.5376 6.5 17.5 6.5C15.8394 6.5 14.3508 7.2359 13.3423 8.39937C13.7887 9.05406 14.1574 9.70577 14.464 10.2574C15.0681 9.20718 16.2014 8.5 17.5 8.5C19.433 8.5 21 10.067 21 12C21 13.933 19.433 15.5 17.5 15.5C16.2965 15.5 15.4804 15.0662 14.8009 14.3866C14.0745 13.6603 13.5149 12.6678 12.8742 11.5144L12.8405 11.4538C12.2395 10.3717 11.5569 9.14265 10.6134 8.19914C9.60541 7.1912 8.2965 6.5 6.5 6.5C3.46243 6.5 1 8.96243 1 12C1 15.0376 3.46243 17.5 6.5 17.5C8.16056 17.5 9.64923 16.7641 10.6577 15.6006C10.2113 14.9459 9.84262 14.2942 9.53605 13.7426C8.93194 14.7928 7.79856 15.5 6.5 15.5C4.567 15.5 3 13.933 3 12Z" fill="#C9C0FF" transform="translate(3.6 3.6) scale(0.7)"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#1E2438"/><path d="M9 17.5V7l8-1.8v10.5" fill="none" stroke="#E2E8F0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="7.4" cy="17.5" r="1.9" fill="#E2E8F0"/><circle cx="15.4" cy="15.7" r="1.9" fill="#E2E8F0"/></svg>';
  }

  function formatDiSourceLine(appName) {
    const clean = String(appName || "").trim();
    if (!clean) return "Playing from External App";
    if (/^playing from\s+/i.test(clean)) return clean;
    return `Playing from ${clean}`;
  }

  function readDiRoomMediaState() {
    const hasMedia = Boolean(currentMediaUrl || currentRoomState?.mediaUrl);
    if (!hasMedia) {
      diRoomPausedViaIsland = false;
      return null;
    }
    const isPlaying =
      playPauseBtn?.getAttribute("aria-label") === "Pause" ||
      Boolean(currentRoomState?.playback?.isPlaying);
    if (!isPlaying && !diRoomPausedViaIsland) {
      return null;
    }
    const meta =
      currentRoomState?.mediaMeta && typeof currentRoomState.mediaMeta === "object"
        ? currentRoomState.mediaMeta
        : {};
    const rawPlatform = String(meta.source || activePlatform || "Watch Together").trim();
    const prettyPlatform =
      rawPlatform === "YOUTUBE"
        ? "YouTube"
        : rawPlatform === "VIMEO"
        ? "Vimeo"
        : rawPlatform === "SOUNDCLOUD"
        ? "SoundCloud"
        : rawPlatform === "LOCAL"
        ? "Local File"
        : rawPlatform || "Watch Together";

    const sliderMax = Number(timelineSlider?.max);
    const sliderVal = Number(timelineSlider?.value);
    const duration =
      Number.isFinite(sliderMax) && sliderMax > 0
        ? sliderMax
        : Number.isFinite(lastKnownDuration) && lastKnownDuration > 0
        ? lastKnownDuration
        : Number(currentRoomState?.playback?.duration) > 0
        ? Number(currentRoomState.playback.duration)
        : 0;
    let position = 0;
    if (Number.isFinite(sliderVal) && sliderVal >= 0 && sliderMax > 0) {
      position = sliderVal;
    } else if (activePlatform === "YOUTUBE" && Number.isFinite(lastPolledYouTubeTime)) {
      position = lastPolledYouTubeTime;
    } else if (activePlatform === "SOUNDCLOUD" && Number.isFinite(lastKnownScPosSec)) {
      position = lastKnownScPosSec;
    } else if (Number.isFinite(lastKnownExtTime) && lastKnownExtTime >= 0) {
      position = lastKnownExtTime;
    } else if (Number.isFinite(Number(currentRoomState?.playback?.currentTime))) {
      position = Math.max(0, Number(currentRoomState.playback.currentTime));
    }
    if (duration > 0) position = clampNumber(position, 0, duration);

    return {
      sourceId: DI_ROOM_SOURCE_ID,
      kind: "room",
      isInternal: true,
      title: String(meta.title || currentRoomState?.mediaTitle || "Room Media").trim() || "Room Media",
      artist: prettyPlatform,
      album: String(currentRoomState?.roomName || "").trim(),
      cover: sanitizeDiImageUrl(meta.poster || ""),
      app: prettyPlatform,
      appIcon: "",
      isPlaying,
      position,
      duration,
      lyrics: "",
      palette: DI_DEFAULT_PALETTE,
    };
  }

  function readDiAmbientState() {
    const activeIds = Array.from(hubSoundNodes.keys());
    const isPlaying = activeIds.length > 0;
    const ids = isPlaying ? activeIds : diPausedAmbientIds;
    if (!ids || ids.length === 0) return null;
    const first = HUB_AMBIENT_SOUNDS.find((s) => s.id === ids[0]);
    const title =
      ids.length === 1
        ? first?.title || "Study Noise"
        : `${first?.title || "Ambience"} +${ids.length - 1}`;
    const artist =
      ids.length > 1
        ? ids
            .map((id) => HUB_AMBIENT_SOUNDS.find((s) => s.id === id)?.title || id)
            .join(", ")
        : first?.desc || "Offline-ready ambient focus loop";
    return {
      sourceId: DI_AMBIENT_SOURCE_ID,
      kind: "ambient",
      isInternal: true,
      title,
      artist,
      album: "",
      cover: "",
      app: "Study Noise",
      appIcon: "",
      isPlaying,
      position: 0,
      duration: 0,
      lyrics: "",
      palette: DI_AMBIENT_PALETTES[first?.id] || DI_DEFAULT_PALETTE,
    };
  }

  const DI_SLOT_PRIORITY = {
    desktopGsmtc: 0,
    extensionTab: 1,
    spotifyApi: 2,
    studyNoise: 3,
    room: 4,
  };

  function classifyDiExternalSlot(payload, sourceId = "") {
    const srcTag = String(payload?.source || payload?.sourceType || "").trim().toLowerCase();
    const sid = String(sourceId || payload?.sourceId || "").trim().toLowerCase();
    if (srcTag === "desktop-gsmtc" || srcTag === "desktopgsmtc" || sid === "desktop-gsmtc") {
      return "desktopGsmtc";
    }
    if (srcTag === "spotify-api" || srcTag === "spotifyapi" || sid === "spotify-api") {
      return "spotifyApi";
    }
    return "extensionTab";
  }

  function isDiHigherExternalPlaying() {
    for (const src of diExternalSources.values()) {
      if (src && src.isPlaying && (src.slot === "desktopGsmtc" || src.slot === "extensionTab")) {
        return true;
      }
    }
    return false;
  }
  window.__jammingIsHigherDiSourcePlaying = isDiHigherExternalPlaying;

  function getDiSourceRank(src) {
    if (!src) return 99;
    if (src.slot && Object.prototype.hasOwnProperty.call(DI_SLOT_PRIORITY, src.slot)) {
      return DI_SLOT_PRIORITY[src.slot];
    }
    if (src.kind === "ambient") return DI_SLOT_PRIORITY.studyNoise;
    if (src.kind === "room") return DI_SLOT_PRIORITY.room;
    return DI_SLOT_PRIORITY.extensionTab;
  }

  function getDiSources() {
    const list = [];
    diExternalSources.forEach((src) => {
      if (src && src.title) list.push(src);
    });
    const ambient = readDiAmbientState();
    if (ambient) {
      ambient.slot = "studyNoise";
      ambient.lastActiveAt = ambient.lastActiveAt || 0;
      list.push(ambient);
    }
    const roomMedia = readDiRoomMediaState();
    if (roomMedia) {
      roomMedia.slot = "room";
      roomMedia.lastActiveAt = roomMedia.lastActiveAt || 0;
      list.push(roomMedia);
    }
    list.sort((a, b) => {
      if (Boolean(a.isPlaying) !== Boolean(b.isPlaying)) {
        return a.isPlaying ? -1 : 1;
      }
      if (a.isPlaying && b.isPlaying) {
        return getDiSourceRank(a) - getDiSourceRank(b);
      }
      const timeDiff = (Number(b.lastActiveAt) || 0) - (Number(a.lastActiveAt) || 0);
      if (timeDiff !== 0) return timeDiff;
      return getDiSourceRank(a) - getDiSourceRank(b);
    });
    return list;
  }

  function getDiActiveSource(sources = getDiSources()) {
    if (!sources.length) {
      diActiveSourceId = null;
      diManualSourceId = null;
      return null;
    }
    // Respect manual dot click only while that source is still playing (or nothing is playing)
    if (diManualSourceId) {
      const manual = sources.find((s) => s.sourceId === diManualSourceId);
      const anyPlaying = sources.some((s) => s.isPlaying);
      if (manual && (manual.isPlaying || !anyPlaying)) {
        diActiveSourceId = manual.sourceId;
        return manual;
      }
      diManualSourceId = null;
    }
    // Always pick highest-priority playing source, else most recently active paused source
    diActiveSourceId = sources[0].sourceId;
    return sources[0];
  }

  function measureDiTitleWidth(text) {
    const clean = String(text || "").trim() || "Now Playing";
    if (diMeasureCtx) {
      diMeasureCtx.font = '600 12px Poppins, Roboto, system-ui, -apple-system, sans-serif';
      return Math.ceil(diMeasureCtx.measureText(clean).width);
    }
    return clean.length * 7;
  }

  function syncDiCollapsedWidth(title) {
    if (!hubNowPlayingPill) return;
    const textW = Math.min(206, measureDiTitleWidth(title) + 12);
    const targetW = clampNumber(Math.round(70 + textW), 240, 290);
    hubNowPlayingPill.style.setProperty("--di-collapsed-w", `${targetW}px`);
  }

  function syncDiMarquee() {
    if (!hubDiTitleViewport || !hubNpTitle) return;
    if (!diIsExpanded) {
      hubDiTitleViewport.classList.remove("is-marquee");
      hubDiTitleViewport.style.removeProperty("--di-marquee-shift");
      return;
    }
    const viewportW = hubDiTitleViewport.clientWidth;
    const titleW = hubNpTitle.scrollWidth;
    if (viewportW > 0 && titleW > viewportW + 4) {
      const shift = Math.ceil(titleW - viewportW + 8);
      const duration = clampNumber(shift / 18 + 4, 6, 16);
      hubDiTitleViewport.style.setProperty("--di-marquee-shift", `-${shift}px`);
      hubDiTitleViewport.style.setProperty("--di-marquee-duration", `${duration.toFixed(1)}s`);
      hubDiTitleViewport.classList.add("is-marquee");
    } else {
      hubDiTitleViewport.classList.remove("is-marquee");
      hubDiTitleViewport.style.removeProperty("--di-marquee-shift");
    }
  }

  function syncDiExpandedHeight() {
    if (!hubNowPlayingPill || !hubDiExpanded) return;
    const measured = Math.ceil(hubDiExpanded.scrollHeight);
    const clamped = clampNumber(measured || 162, 158, 175);
    hubNowPlayingPill.style.setProperty("--di-expanded-h", `${clamped}px`);
  }

  function renderDiSourceDots(sources, activeSource) {
    if (!hubDiSourceDots || !hubNowPlayingPill) return;
    const hasMulti = sources.length > 1;
    hubNowPlayingPill.classList.toggle("has-multi-sources", hasMulti);
    hubDiSourceDots.hidden = !hasMulti;
    const sig = sources.map((s) => `${s.sourceId}:${s.sourceId === activeSource?.sourceId ? 1 : 0}`).join("|");
    if (sig === diLastSourcesSig) return;
    diLastSourcesSig = sig;
    if (!hasMulti) {
      hubDiSourceDots.innerHTML = "";
      return;
    }
    hubDiSourceDots.innerHTML = sources
      .map((src) => {
        const isActive = src.sourceId === activeSource?.sourceId;
        const label = escapeHtml(`Switch to ${src.title} (${src.app})`);
        return `<button type="button" class="hub-di-source-dot${isActive ? " is-active" : ""}" role="tab" aria-selected="${isActive ? "true" : "false"}" aria-label="${label}" title="${label}" data-di-source-id="${escapeHtml(src.sourceId)}"></button>`;
      })
      .join("");
  }

  function renderDynamicIslandProgress(src) {
    if (!hubNowPlayingPill || !hubDiProgressRow || !hubDiSeek || !hubDiAmbientBar) return;
    if (diIsScrubbing && src?.sourceId === diActiveSourceId) return;
    const dur = Number(src?.duration) || 0;
    const pos = dur > 0 ? clampNumber(Number(src?.position) || 0, 0, dur) : 0;
    if (dur <= 0) {
      if (diLastAmbientMode !== true) {
        diLastAmbientMode = true;
        hubDiProgressRow.classList.add("is-ambient");
        hubDiAmbientBar.hidden = false;
        hubDiSeek.hidden = true;
      }
      if (hubDiTimeElapsed && diLastElapsedText !== "0:00") {
        diLastElapsedText = "0:00";
        hubDiTimeElapsed.textContent = "0:00";
      }
      if (hubDiTimeRemaining && diLastRemainingText !== "-0:00") {
        diLastRemainingText = "-0:00";
        hubDiTimeRemaining.textContent = "-0:00";
      }
      return;
    }

    const elapsedText = formatDiTime(pos);
    const remainingText = `-${formatDiTime(Math.max(0, dur - pos))}`;
    if (
      diLastAmbientMode === false &&
      diLastSeekMax === dur &&
      elapsedText === diLastElapsedText &&
      remainingText === diLastRemainingText
    ) {
      return;
    }

    if (diLastAmbientMode !== false) {
      diLastAmbientMode = false;
      hubDiProgressRow.classList.remove("is-ambient");
      hubDiAmbientBar.hidden = true;
      hubDiSeek.hidden = false;
    }
    const pctStr = `${((pos / dur) * 100).toFixed(2)}%`;
    if (pctStr !== diLastProgressPct) {
      diLastProgressPct = pctStr;
      hubNowPlayingPill.style.setProperty("--di-progress", pctStr);
    }
    if (!diIsScrubbing) {
      if (diLastSeekMax !== dur) {
        diLastSeekMax = dur;
        hubDiSeek.max = String(dur);
        hubDiSeek.setAttribute("aria-valuemin", "0");
        hubDiSeek.setAttribute("aria-valuemax", String(Math.round(dur)));
      }
      diLastSeekVal = pos;
      hubDiSeek.value = String(pos);
      hubDiSeek.setAttribute("aria-valuenow", String(Math.round(pos)));
      hubDiSeek.setAttribute("aria-valuetext", `${elapsedText} of ${formatDiTime(dur)}`);
    }
    if (hubDiTimeElapsed && elapsedText !== diLastElapsedText) {
      diLastElapsedText = elapsedText;
      hubDiTimeElapsed.textContent = elapsedText;
    }
    if (hubDiTimeRemaining && remainingText !== diLastRemainingText) {
      diLastRemainingText = remainingText;
      hubDiTimeRemaining.textContent = remainingText;
    }
  }
  const renderDiProgress = renderDynamicIslandProgress;

  function clearDiHoverTimers() {
    clearTimeout(diHoverOpenTimer);
    clearTimeout(diHoverCloseTimer);
    diHoverOpenTimer = null;
    diHoverCloseTimer = null;
  }

  function stopDiTickTimer() {
    if (diTickTimer) {
      clearInterval(diTickTimer);
      diTickTimer = null;
    }
    diLastTickAt = 0;
  }

  function ensureDiTickTimer() {
    const shouldTick =
      isHubModeActive() &&
      hubNowPlayingPill &&
      !hubNowPlayingPill.hidden &&
      getDiSources().some((s) => s.kind === "room" || (s.isPlaying && Number(s.duration) > 0));
    if (!shouldTick) {
      stopDiTickTimer();
      return;
    }
    if (diTickTimer) return;
    stopDiTickTimer();
    diLastTickAt = Date.now();
    diTickTimer = setInterval(() => {
      const now = Date.now();
      diLastTickAt = now;
      if (!isHubModeActive()) {
        stopDiTickTimer();
        return;
      }
      let didExternalAdvance = false;
      diExternalSources.forEach((src) => {
        if (src.isPlaying && src.duration > 0) {
          const isScrubbingThis = diIsScrubbing && src.sourceId === diActiveSourceId;
          if (!isScrubbingThis) {
            const anchor = diExternalAnchors.get(src.sourceId);
            if (anchor) {
              src.position = getDiProjectedPosition(anchor, now);
            }
            if (src.sourceId === diActiveSourceId) didExternalAdvance = true;
          }
        }
      });
      const sources = getDiSources();
      const active = getDiActiveSource(sources);
      if (!active) {
        updateHubNowPlayingPill();
        return;
      }
      if (active.kind === "room" || didExternalAdvance) {
        renderDynamicIslandProgress(active);
        if (active.kind === "room") {
          hubNowPlayingPill.classList.toggle("is-paused", !active.isPlaying);
        }
      }
    }, 1000);
  }

  function setDynamicIslandExpanded(expanded, { pinned = false } = {}) {
    if (!hubNowPlayingPill) return;
    const next = Boolean(expanded) && isHubModeActive() && getDiSources().length > 0;
    clearDiHoverTimers();
    diIsExpanded = next;
    if (next) {
      if (pinned) diPinnedOpen = true;
      hubNowPlayingPill.classList.add("is-expanded");
      hubDiCollapsed?.setAttribute("aria-expanded", "true");
      hubDiExpanded?.setAttribute("aria-hidden", "false");
      requestAnimationFrame(() => {
        syncDiMarquee();
      });
    } else {
      diPinnedOpen = false;
      hubNowPlayingPill.classList.remove("is-expanded");
      hubDiCollapsed?.setAttribute("aria-expanded", "false");
      hubDiExpanded?.setAttribute("aria-hidden", "true");
      hubDiTitleViewport?.classList.remove("is-marquee");
    }
  }

  function renderDynamicIslandMeta(sources, active, { force = false } = {}) {
    if (!hubNowPlayingPill || !hubNpTitle || !active) return;
    const coverUrl = sanitizeDiImageUrl(active.coverDataUrl || active.cover);
    const appIconUrl = sanitizeDiImageUrl(active.appIcon);
    const accentKey = active.accentPalette ? active.accentPalette.accentRgb : "";
    const sourceLine = formatDiSourceLine(active.app);
    const metaKey = [
      active.sourceId,
      active.kind,
      active.trackKey || "",
      active.title,
      active.artist || "",
      active.album || "",
      coverUrl,
      sourceLine,
      appIconUrl,
      accentKey,
      active.isPlaying ? "1" : "0",
      String(sources.length),
    ].join("\u0001");

    if (!force && metaKey === diCurrentMetaKey) return;
    diCurrentMetaKey = metaKey;

    hubNowPlayingPill.classList.toggle("is-paused", !active.isPlaying);
    if (hubNpTitle.textContent !== active.title) {
      hubNpTitle.textContent = active.title;
    }
    if (hubDiCollapsedTitle && hubDiCollapsedTitle.textContent !== active.title) {
      hubDiCollapsedTitle.textContent = active.title;
    }
    if (hubDiHeadSub) {
      const subText = String(active.artist || active.app || "").trim();
      if (hubDiHeadSub.textContent !== subText) hubDiHeadSub.textContent = subText;
      hubDiHeadSub.hidden = !subText;
    }
    hubDiCollapsed?.setAttribute(
      "aria-label",
      `${active.title} — expand Now Playing controls`
    );

    if (hubDiArtist) {
      if (hubDiArtist.textContent !== "") hubDiArtist.textContent = "";
      hubDiArtist.hidden = true;
    }
    if (hubDiAlbum) {
      const albumText = String(active.album || "").trim();
      if (hubDiAlbum.textContent !== albumText) hubDiAlbum.textContent = albumText;
      hubDiAlbum.hidden = !albumText;
    }
    if (hubDiSourceLine && hubDiSourceLine.textContent !== sourceLine) {
      hubDiSourceLine.textContent = sourceLine;
    }

    const coverKey = `${coverUrl}|${accentKey}|${active.kind}|${active.sourceId}|${active.title}`;
    if (coverUrl) {
      if (hubDiMiniCover && hubDiMiniCover.dataset.coverSrc !== coverUrl) {
        hubDiMiniCover.dataset.coverSrc = coverUrl;
        hubDiMiniCover.src = coverUrl;
      }
      if (hubDiMiniCover) hubDiMiniCover.hidden = false;
      if (hubDiMiniFallback) hubDiMiniFallback.hidden = true;
    } else {
      if (hubDiMiniCover) {
        hubDiMiniCover.hidden = true;
        delete hubDiMiniCover.dataset.coverSrc;
        hubDiMiniCover.removeAttribute("src");
      }
      if (hubDiMiniFallback) hubDiMiniFallback.hidden = false;
    }

    if (coverKey !== diCurrentCoverKey) {
      diCurrentCoverKey = coverKey;
      sampleDiCoverPalette(
        coverUrl,
        active.palette || DI_DEFAULT_PALETTE,
        active.accentPalette || null
      );
    }

    const badgeKey = `${appIconUrl}|${active.app}|${active.kind}`;
    if (badgeKey !== diCurrentBadgeKey) {
      diCurrentBadgeKey = badgeKey;
      if (hubDiSourceBadgeSvg) {
        hubDiSourceBadgeSvg.innerHTML = getDiSourceBadgeSvg(active.app, active.kind);
      }
      if (appIconUrl && hubDiSourceBadgeImg) {
        hubDiSourceBadgeImg.src = appIconUrl;
        hubDiSourceBadgeImg.hidden = false;
        if (hubDiSourceBadgeSvg) hubDiSourceBadgeSvg.hidden = true;
      } else {
        if (hubDiSourceBadgeImg) {
          hubDiSourceBadgeImg.hidden = true;
          hubDiSourceBadgeImg.removeAttribute("src");
        }
        if (hubDiSourceBadgeSvg) hubDiSourceBadgeSvg.hidden = false;
      }
    }

    if (hubDiPlayBtn) {
      hubDiPlayBtn.title = active.isPlaying ? "Pause" : "Play";
      hubDiPlayBtn.setAttribute("aria-label", active.isPlaying ? "Pause" : "Play");
      hubDiPlayBtn.setAttribute("aria-pressed", String(Boolean(active.isPlaying)));
    }

    renderDiSourceDots(sources, active);

    if (active.title !== diLastRenderedTitle || force) {
      diLastRenderedTitle = active.title;
    }

    if (diIsExpanded) {
      requestAnimationFrame(() => {
        syncDiMarquee();
      });
    }
  }

  function updateHubNowPlayingPill() {
    if (!hubNowPlayingPill || !hubNpTitle) return;
    const sources = getDiSources();
    const active = getDiActiveSource(sources);

    if (!active || !isHubModeActive()) {
      stopDiTickTimer();
      clearDiHoverTimers();
      diIsExpanded = false;
      diPinnedOpen = false;
      diCurrentMetaKey = "";
      diLastElapsedText = "";
      diLastRemainingText = "";
      diLastProgressPct = "";
      diLastSeekMax = NaN;
      diLastSeekVal = NaN;
      diLastAmbientMode = null;
      hubNowPlayingPill.classList.remove("is-expanded", "is-visible");
      hubDiCollapsed?.setAttribute("aria-expanded", "false");
      hubDiExpanded?.setAttribute("aria-hidden", "true");
      if (!hubNowPlayingPill.hidden && !diHideTimer) {
        diHideTimer = setTimeout(() => {
          diHideTimer = null;
          if (getDiSources().length === 0 || !isHubModeActive()) {
            hubNowPlayingPill.hidden = true;
          }
        }, DI_HIDE_TRANSITION_MS);
      }
      return;
    }

    if (diHideTimer) {
      clearTimeout(diHideTimer);
      diHideTimer = null;
    }

    const wasHidden = hubNowPlayingPill.hidden;
    if (wasHidden) {
      hubNowPlayingPill.hidden = false;
    }

    renderDynamicIslandMeta(sources, active, { force: wasHidden });
    renderDynamicIslandProgress(active);

    if (wasHidden) {
      void hubNowPlayingPill.offsetWidth;
      hubNowPlayingPill.classList.add("is-visible");
    } else if (!hubNowPlayingPill.classList.contains("is-visible")) {
      hubNowPlayingPill.classList.add("is-visible");
    }

    ensureDiTickTimer();
  }

  function dispatchDiMediaControl(action, value, source) {
    const sourceTag =
      source?.slot === "desktopGsmtc"
        ? "desktop-gsmtc"
        : source?.slot === "spotifyApi"
        ? "spotify-api"
        : source?.slot === "extensionTab"
        ? "extension-tab"
        : source?.kind || null;
    const detail = {
      action,
      value: value === undefined ? null : value,
      sourceId: source?.sourceId || null,
      source: sourceTag,
      app: source?.app || null,
      internal: Boolean(source?.isInternal),
    };
    window.postMessage(
      {
        type: "JAMMING_MEDIA_CONTROL",
        action: detail.action,
        value: detail.value,
        sourceId: detail.sourceId,
        source: detail.source,
        app: detail.app,
        internal: detail.internal,
      },
      "*"
    );
    window.dispatchEvent(new CustomEvent("jamming-media-control", { detail }));
  }

  function clearDiExternalSlot(slotName) {
    const idsToDelete = [];
    diExternalSources.forEach((src, id) => {
      if (src && src.slot === slotName) idsToDelete.push(id);
    });
    idsToDelete.forEach((id) => {
      clearDiExternalIdleTimer(id);
      diExternalSources.delete(id);
      diExternalAnchors.delete(id);
      if (diActiveSourceId === id) diActiveSourceId = null;
      if (diManualSourceId === id) diManualSourceId = null;
    });
  }

  function clearDiExternalIdleTimer(sourceId) {
    const timer = diExternalIdleTimers.get(sourceId);
    if (timer) {
      clearTimeout(timer);
      diExternalIdleTimers.delete(sourceId);
    }
  }

  function scheduleDiExternalIdleClear(sourceId) {
    clearDiExternalIdleTimer(sourceId);
    const timer = setTimeout(() => {
      diExternalIdleTimers.delete(sourceId);
      const src = diExternalSources.get(sourceId);
      if (!src || src.isPlaying) return;
      diExternalSources.delete(sourceId);
      diExternalAnchors.delete(sourceId);
      if (diActiveSourceId === sourceId) diActiveSourceId = null;
      updateHubNowPlayingPill();
    }, DI_EXTERNAL_IDLE_CLEAR_MS);
    diExternalIdleTimers.set(sourceId, timer);
  }

  function updateExternalNowPlaying(payload, originSourceTag = "") {
    const taggedPayload =
      payload && typeof payload === "object"
        ? originSourceTag && !payload.source
          ? { ...payload, source: originSourceTag }
          : payload
        : null;
    const incomingSlot = originSourceTag
      ? classifyDiExternalSlot({ source: originSourceTag })
      : taggedPayload
      ? classifyDiExternalSlot(taggedPayload)
      : "";

    if (!taggedPayload) {
      if (incomingSlot) {
        // Clear ONLY the slot that reported null so other sources (extension/desktop/Spotify) survive
        clearDiExternalSlot(incomingSlot);
      } else {
        diExternalIdleTimers.forEach((timer) => clearTimeout(timer));
        diExternalIdleTimers.clear();
        diActiveSourceId = null;
        diManualSourceId = null;
        diExternalSources.clear();
        diExternalAnchors.clear();
      }
      updateHubNowPlayingPill();
      return;
    }

    const rawApp = String(taggedPayload.app || "").trim();
    const rawSourceId = String(taggedPayload.sourceId || "").trim();
    const fallbackSlug = rawApp
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const sourceId =
      incomingSlot === "desktopGsmtc"
        ? rawSourceId || "desktop-gsmtc"
        : incomingSlot === "spotifyApi"
        ? rawSourceId || "spotify-api"
        : rawSourceId || fallbackSlug || "external";
    const resolvedSlot = classifyDiExternalSlot(taggedPayload, sourceId);
    payload = taggedPayload;

    if (payload.clear === true && !rawSourceId && !rawApp) {
      clearDiExternalSlot(resolvedSlot);
      updateHubNowPlayingPill();
      return;
    }

    if (!rawSourceId && !rawApp && !String(payload.title || "").trim() && payload.isPlaying === false) {
      const nowMs = Date.now();
      diExternalSources.forEach((src, id) => {
        if (src?.slot !== resolvedSlot) return;
        const anchor = diExternalAnchors.get(id);
        if (anchor) {
          anchor.baseTime = getDiProjectedPosition(anchor, nowMs);
          anchor.anchorAtMs = nowMs;
          anchor.isPlaying = false;
          src.position = anchor.baseTime;
        }
        src.isPlaying = false;
        scheduleDiExternalIdleClear(id);
      });
      updateHubNowPlayingPill();
      return;
    }

    if (payload.clear === true || (!String(payload.title || "").trim() && payload.isPlaying === false)) {
      clearDiExternalIdleTimer(sourceId);
      diExternalSources.delete(sourceId);
      diExternalAnchors.delete(sourceId);
      if (diActiveSourceId === sourceId) diActiveSourceId = null;
      if (diManualSourceId === sourceId) diManualSourceId = null;
      updateHubNowPlayingPill();
      return;
    }

    const existing = diExternalSources.get(sourceId);
    const existingAnchor = diExternalAnchors.get(sourceId) || null;
    const title = String(payload.title ?? existing?.title ?? "").trim();
    if (!title) return;

    const nextArtist = String(payload.artist ?? existing?.artist ?? "").trim();
    const durationRaw = Number(payload.duration ?? existing?.duration ?? 0);
    const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : 0;
    const trackKey = getDiTrackKey(sourceId, title, duration);
    const incomingRawPos = payload.position !== undefined && payload.position !== null
      ? payload.position
      : payload.currentTime;
    const incomingPosProvided = incomingRawPos !== undefined && incomingRawPos !== null;
    const positionRaw = Number(incomingRawPos ?? existing?.position ?? 0);
    const incomingPosition =
      Number.isFinite(positionRaw) && positionRaw >= 0
        ? duration > 0
          ? clampNumber(positionRaw, 0, duration)
          : positionRaw
        : 0;
    const isPlaying =
      typeof payload.isPlaying === "boolean"
        ? payload.isPlaying
        : existing?.isPlaying ?? true;
    const incomingTabId =
      payload.tabId !== undefined && payload.tabId !== null
        ? payload.tabId
        : payload.sourceTabId !== undefined && payload.sourceTabId !== null
        ? payload.sourceTabId
        : existingAnchor?.tabId ?? null;
    const rawSentAt = Number(payload.sentAt);
    const incomingSentAt = Number.isFinite(rawSentAt) && rawSentAt > 0 ? rawSentAt : null;
    const isUserSeek = Boolean(payload.userSeek);

    // Ignore paused background tab updates when another tab/source is actively playing
    const otherExternalPlaying = Array.from(diExternalSources.values()).some(
      (s) => s.sourceId !== sourceId && s.isPlaying
    );
    if (!isPlaying && otherExternalPlaying && !existing) {
      return;
    }
    if (
      !isPlaying &&
      existingAnchor?.isPlaying &&
      incomingTabId !== null &&
      existingAnchor.tabId !== null &&
      incomingTabId !== existingAnchor.tabId
    ) {
      return;
    }

    const sameTrack = Boolean(existingAnchor && existingAnchor.trackKey === trackKey);
    // Drop strictly out-of-order stale packets for the same track while playing
    if (
      sameTrack &&
      isPlaying &&
      !isUserSeek &&
      incomingSentAt !== null &&
      existingAnchor.lastSentAt !== null &&
      incomingSentAt < existingAnchor.lastSentAt
    ) {
      return;
    }

    const sameCover =
      payload.cover === undefined ||
      sanitizeDiImageUrl(payload.cover) === (existing?.cover || "");
    const rawCover = payload.cover !== undefined ? payload.cover : existing?.cover || "";
    const rawCoverDataUrl =
      payload.coverDataUrl !== undefined
        ? payload.coverDataUrl
        : sameCover
        ? existing?.coverDataUrl || ""
        : "";
    const nextCover = sanitizeDiImageUrl(rawCover);
    const nextCoverDataUrl = sanitizeDiImageUrl(rawCoverDataUrl);
    const nextAlbum = String(payload.album ?? existing?.album ?? "").trim();
    const nextApp = rawApp || existing?.app || "External App";
    const nextAppIcon = sanitizeDiImageUrl(
      payload.appIcon !== undefined ? payload.appIcon : existing?.appIcon || ""
    );
    const explicitAccentPalette =
      payload.accentColor !== undefined
        ? buildPaletteFromAccentColor(payload.accentColor, payload.tintRgb || null)
        : sameCover
        ? existing?.accentPalette || null
        : null;

    const metaUnchanged = Boolean(
      existing &&
        sameTrack &&
        existing.isPlaying === isPlaying &&
        existing.artist === nextArtist &&
        existing.album === nextAlbum &&
        existing.cover === nextCover &&
        existing.coverDataUrl === nextCoverDataUrl &&
        existing.app === nextApp &&
        existing.appIcon === nextAppIcon &&
        (existing.accentPalette?.accentRgb || "") === (explicitAccentPalette?.accentRgb || "")
    );

    const nowMs = Date.now();
    const projected = sameTrack ? getDiProjectedPosition(existingAnchor, nowMs) : incomingPosition;
    let nextAnchor;

    if (!sameTrack) {
      nextAnchor = {
        trackKey,
        tabId: incomingTabId,
        baseTime: incomingPosition,
        anchorAtMs: nowMs,
        lastSentAt: incomingSentAt,
        isPlaying,
        duration,
      };
    } else if (isUserSeek || existingAnchor.isPlaying !== isPlaying) {
      nextAnchor = {
        trackKey,
        tabId: incomingTabId,
        baseTime: incomingPosProvided ? incomingPosition : projected,
        anchorAtMs: nowMs,
        lastSentAt:
          incomingSentAt !== null
            ? Math.max(incomingSentAt, existingAnchor.lastSentAt ?? 0)
            : existingAnchor.lastSentAt,
        isPlaying,
        duration: duration > 0 ? duration : existingAnchor.duration,
      };
    } else if (isPlaying) {
      const nextDuration = duration > 0 ? duration : existingAnchor.duration;
      const clampedIncoming = nextDuration > 0 ? clampNumber(incomingPosition, 0, nextDuration) : incomingPosition;
      const drift = incomingPosProvided ? clampedIncoming - projected : 0;
      const shouldIgnoreTime =
        !incomingPosProvided || (drift < 0 && drift > -3) || (drift >= 0 && drift < 1.5);
      if (shouldIgnoreTime && metaUnchanged) {
        if (incomingSentAt !== null) {
          existingAnchor.lastSentAt = Math.max(incomingSentAt, existingAnchor.lastSentAt ?? 0);
        }
        return;
      }
      const shouldReanchor = !shouldIgnoreTime;
      nextAnchor = {
        trackKey,
        tabId: incomingTabId,
        baseTime: shouldReanchor ? clampedIncoming : existingAnchor.baseTime,
        anchorAtMs: shouldReanchor ? nowMs : existingAnchor.anchorAtMs,
        lastSentAt:
          incomingSentAt !== null
            ? Math.max(incomingSentAt, existingAnchor.lastSentAt ?? 0)
            : existingAnchor.lastSentAt,
        isPlaying: true,
        duration: nextDuration,
      };
    } else {
      const nextDuration = duration > 0 ? duration : existingAnchor.duration;
      nextAnchor = {
        trackKey,
        tabId: incomingTabId,
        baseTime: incomingPosProvided
          ? nextDuration > 0
            ? clampNumber(incomingPosition, 0, nextDuration)
            : incomingPosition
          : existingAnchor.baseTime,
        anchorAtMs: nowMs,
        lastSentAt:
          incomingSentAt !== null
            ? Math.max(incomingSentAt, existingAnchor.lastSentAt ?? 0)
            : existingAnchor.lastSentAt,
        isPlaying: false,
        duration: nextDuration,
      };
    }

    diExternalAnchors.set(sourceId, nextAnchor);
    const stablePosition = getDiProjectedPosition(nextAnchor, nowMs);

    const nextSource = {
      sourceId,
      slot: resolvedSlot,
      lastActiveAt: isPlaying ? nowMs : existing?.lastActiveAt || nowMs,
      trackKey,
      tabId: nextAnchor.tabId,
      sourceTabId: nextAnchor.tabId,
      kind: "external",
      isInternal: false,
      title,
      artist: nextArtist,
      album: nextAlbum,
      cover: nextCover,
      coverDataUrl: nextCoverDataUrl,
      app: nextApp,
      appIcon: nextAppIcon,
      isPlaying,
      position: stablePosition,
      duration: nextAnchor.duration,
      accentPalette: explicitAccentPalette,
      palette: DI_DEFAULT_PALETTE,
    };

    const wasAlreadyKnown = diExternalSources.has(sourceId);
    const wasPlaying = Boolean(existing?.isPlaying);
    diExternalSources.set(sourceId, nextSource);
    if (!diActiveSourceId || (!wasPlaying && isPlaying)) {
      // Newly playing source yields to strict priority selector instead of staying stuck on a paused source
      diManualSourceId = null;
      diActiveSourceId = null;
    } else if (!wasAlreadyKnown && isPlaying) {
      diManualSourceId = null;
    }

    if (isPlaying) {
      clearDiExternalIdleTimer(sourceId);
    } else {
      scheduleDiExternalIdleClear(sourceId);
    }

    diLastTickAt = nowMs;
    updateHubNowPlayingPill();
  }

  function cycleDiAmbientTrack(direction) {
    const step = direction < 0 ? -1 : 1;
    const activeIds = Array.from(hubSoundNodes.keys());
    const refIds = activeIds.length > 0 ? activeIds : diPausedAmbientIds;
    const currentId = refIds[0] || HUB_AMBIENT_SOUNDS[0].id;
    const currentIdx = Math.max(
      0,
      HUB_AMBIENT_SOUNDS.findIndex((s) => s.id === currentId)
    );
    const nextIdx = (currentIdx + step + HUB_AMBIENT_SOUNDS.length) % HUB_AMBIENT_SOUNDS.length;
    const nextSound = HUB_AMBIENT_SOUNDS[nextIdx];
    if (!nextSound) return;

    diSuspendingAmbient = true;
    activeIds.forEach((id) => stopHubAmbientSound(id));
    diPausedAmbientIds = [];
    startHubAmbientSound(nextSound.id);
    diSuspendingAmbient = false;
    renderHubAudioList();
    updateHubNowPlayingPill();
  }

  function toggleDiPlayback() {
    const active = getDiActiveSource();
    if (!active) return;

    if (active.kind === "ambient") {
      const activeIds = Array.from(hubSoundNodes.keys());
      if (activeIds.length > 0) {
        diPausedAmbientIds = activeIds.slice();
        diSuspendingAmbient = true;
        activeIds.forEach((id) => stopHubAmbientSound(id));
        diSuspendingAmbient = false;
        dispatchDiMediaControl("pause", null, active);
      } else {
        const toResume = diPausedAmbientIds.length > 0 ? diPausedAmbientIds.slice() : [HUB_AMBIENT_SOUNDS[0].id];
        diPausedAmbientIds = [];
        diSuspendingAmbient = true;
        toResume.forEach((id) => startHubAmbientSound(id));
        diSuspendingAmbient = false;
        dispatchDiMediaControl("play", null, active);
      }
      renderHubAudioList();
      updateHubNowPlayingPill();
      return;
    }

    if (active.kind === "room") {
      if (activeRoomCode && !canControlPlayback()) {
        notifyControlDenied();
        return;
      }
      const targetAction = active.isPlaying ? "pause" : "play";
      diRoomPausedViaIsland = targetAction === "pause";
      playPauseBtn?.click();
      dispatchDiMediaControl(targetAction, null, active);
      setTimeout(updateHubNowPlayingPill, 60);
      return;
    }

    const nextPlaying = !active.isPlaying;
    const nowMs = Date.now();
    const anchor = diExternalAnchors.get(active.sourceId);
    if (anchor) {
      anchor.baseTime = getDiProjectedPosition(anchor, nowMs);
      anchor.anchorAtMs = nowMs;
      anchor.isPlaying = nextPlaying;
      active.position = anchor.baseTime;
    }
    active.isPlaying = nextPlaying;
    diLastTickAt = nowMs;
    if (nextPlaying) clearDiExternalIdleTimer(active.sourceId);
    else scheduleDiExternalIdleClear(active.sourceId);
    dispatchDiMediaControl(nextPlaying ? "play" : "pause", null, active);
    updateHubNowPlayingPill();
  }

  function handleDiSkip(direction) {
    const active = getDiActiveSource();
    if (!active) return;
    const action = direction < 0 ? "prev" : "next";

    if (active.kind === "ambient") {
      cycleDiAmbientTrack(direction);
      dispatchDiMediaControl(action, null, active);
      return;
    }

    if (active.kind === "room") {
      if (action === "next" && Array.isArray(roomQueue) && roomQueue.length > 0 && canControlPlayback()) {
        maybeAutoAdvanceQueue();
      } else if (action === "prev" && canControlPlayback() && timelineSlider && Number(timelineSlider.max) > 0) {
        timelineSlider.value = "0";
        timelineSlider.dispatchEvent(new Event("change", { bubbles: true }));
      }
      dispatchDiMediaControl(action, null, active);
      setTimeout(updateHubNowPlayingPill, 80);
      return;
    }

    dispatchDiMediaControl(action, null, active);
  }

  // Expose universal external music receiver & dev preview helper
  window.updateExternalNowPlaying = updateExternalNowPlaying;
  window.__previewDynamicIsland = (override, opts = {}) => {
    if (override === null) {
      updateExternalNowPlaying({ sourceId: DI_PREVIEW_SOURCE_ID, clear: true });
      return;
    }
    const sample = {
      sourceId: DI_PREVIEW_SOURCE_ID,
      title: "Midnight Echoes",
      artist: "Tame Impala, Solange",
      album: "LATE NIGHT SESSIONS",
      cover: DI_PREVIEW_COVER_DATA_URI,
      app: "Spotify",
      isPlaying: true,
      position: 171,
      duration: 187,
      ...(override && typeof override === "object" ? override : {}),
    };
    updateExternalNowPlaying(sample);
    if (isHubModeActive() && opts?.expanded !== false) {
      setDynamicIslandExpanded(true, { pinned: true });
    } else if (!isHubModeActive()) {
      console.info(
        "[Dynamic Island] Preview track loaded. Enter a Room Hub to see the expanded Dynamic Island."
      );
    }
    return sample;
  };

  let diExtActivityDirectReceived = false;

  function normalizeIncomingStudyActivity(raw) {
    if (!raw || typeof raw !== "object" || raw.isPlaying === false) return null;
    const platform = String(raw.platform || raw.app || "").trim().slice(0, 32);
    const title = String(raw.title || "").trim().slice(0, 120);
    if (!platform && !title) return null;
    let platformKey = String(raw.platformKey || raw.app || platform || "media")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24);
    if (!platformKey) platformKey = "media";
    return {
      platform: platform || "Media",
      platformKey,
      title: title || "Playing media",
      isPlaying: true,
    };
  }

  window.addEventListener("beforeunload", () => {
    if (activeObjectUrl) {
      try {
        URL.revokeObjectURL(activeObjectUrl);
      } catch (_) {}
      activeObjectUrl = null;
    }
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "JAMMING_ACTIVITY_UPDATE") {
      diExtActivityDirectReceived = true;
      window.dispatchEvent(
        new CustomEvent("jamming:study-activity", {
          detail: normalizeIncomingStudyActivity(data.payload),
        })
      );
      return;
    }
    if (data.type === "JAMMING_NOW_PLAYING") {
      const originTag =
        data.source === "desktop-gsmtc" || data.payload?.source === "desktop-gsmtc"
          ? "desktop-gsmtc"
          : data.source === "spotify-api" || data.payload?.source === "spotify-api"
          ? "spotify-api"
          : "extension-tab";
      const payload = data.payload ?? null;
      updateExternalNowPlaying(payload, originTag);
      if (!diExtActivityDirectReceived) {
        window.dispatchEvent(
          new CustomEvent("jamming:study-activity", {
            detail: normalizeIncomingStudyActivity(payload),
          })
        );
      }
    }
  });

  try {
    window.postMessage({ type: "JAMMING_REQUEST_NOW_PLAYING" }, window.location.origin);
  } catch (_) {}
  if (!window.JammingNativeBridge?.isDesktopApp && currentUser?.spotifyConnected) {
    startSpotifyPolling();
  }

  function applyHubVolumeState() {
    if (hubMasterGain && hubAudioCtx) {
      try {
        hubMasterGain.gain.setTargetAtTime(hubIsMuted ? 0 : hubMasterVolume, hubAudioCtx.currentTime, 0.04);
      } catch (_) {}
    }
    const pct = hubIsMuted ? 0 : Math.round(hubMasterVolume * 100);
    if (hubSoundPct) hubSoundPct.textContent = `${pct}%`;
    if (hubSoundSlider && document.activeElement !== hubSoundSlider) {
      hubSoundSlider.value = String(Math.round(hubMasterVolume * 100));
    }
    hubDockSoundBtn?.classList.toggle("is-muted", hubIsMuted || hubMasterVolume <= 0);
    hubSoundMuteBtn?.classList.toggle("is-muted", hubIsMuted || hubMasterVolume <= 0);
  }

  function setHubSoundPopoverOpen(open) {
    if (!hubSoundPopover) return;
    hubSoundPopover.hidden = !open;
    hubDockSoundBtn?.setAttribute("aria-expanded", open ? "true" : "false");
    hubDockSoundBtn?.classList.toggle("is-active", open);
  }

  function updateHubChatBadge() {
    if (!hubChatUnreadBadge) return;
    if (hubChatUnreadCount > 0 && !hubIsChatOpen) {
      hubChatUnreadBadge.textContent = hubChatUnreadCount > 99 ? "99+" : String(hubChatUnreadCount);
      hubChatUnreadBadge.hidden = false;
    } else {
      hubChatUnreadBadge.textContent = "0";
      hubChatUnreadBadge.hidden = true;
    }
  }

  function onRoomHubReceiveMessage(msg) {
    if (!msg || !activeRoomCode) return;
    if (isHubModeActive() && !hubIsChatOpen) {
      hubChatUnreadCount += 1;
      updateHubChatBadge();
    }
  }

  function setHubLeftDrawer(drawerKey, forceOpen = false, opts = {}) {
    const next =
      drawerKey && hubLeftDrawers[drawerKey]
        ? !forceOpen && hubActiveLeftDrawer === drawerKey
          ? null
          : drawerKey
        : null;
    if (next && isCompactHubViewport() && !opts.skipCloseOthers) {
      if (hubIsStudyOpen) {
        setHubStudyOpen(false, { preserveSession: true, skipCloseOthers: true, skipPersist: true });
      }
      if (hubIsChatOpen) {
        setHubChatOpen(false, { skipCloseOthers: true, skipPersist: true });
      }
    }
    hubActiveLeftDrawer = next;
    Object.entries(hubLeftDrawers).forEach(([key, el]) => {
      if (!el) return;
      const open = key === next;
      el.classList.toggle("is-open", open);
      el.setAttribute("aria-hidden", open ? "false" : "true");
      el.inert = !open;
    });
    if (next === "tasks" && hubCenterTasksDismissed && !hubIsStudyOpen && !isCompactHubViewport()) {
      hubCenterTasksDismissed = false;
    }
    if (next) {
      hubLastFocusedPanel = next;
    } else if (
      hubLastFocusedPanel &&
      ["reports", "tasks", "audio", "call", "settings"].includes(hubLastFocusedPanel)
    ) {
      hubLastFocusedPanel = hubIsStudyOpen ? "study" : hubIsChatOpen ? "chat" : null;
    }
    updateHubCenterTasksVisibility();
    hubDockTasksBtn?.classList.toggle("is-active", next === "tasks");
    hubDockTasksBtn?.setAttribute("aria-pressed", String(next === "tasks"));
    hubDockAudioBtn?.classList.toggle("is-active", next === "audio" || hubSoundNodes.size > 0);
    hubDockAudioBtn?.setAttribute("aria-pressed", String(next === "audio"));
    hubDockCallBtn?.classList.toggle("is-active", next === "call" || hasLocalCallActive());
    hubDockCallBtn?.setAttribute("aria-pressed", String(next === "call"));
    hubDockSettingsBtn?.classList.toggle("is-active", next === "settings");
    hubDockSettingsBtn?.setAttribute("aria-pressed", String(next === "settings"));
    if (next === "call") syncHubCallDrawerUI();
    if (next === "settings") populateHubSettingsForm();
    if (next === "tasks") renderHubTasksUI();
    if (next === "audio") renderHubAudioList();
    if (next === "reports") {
      renderHubReportsUI();
      fetchHubStudyReports();
    }
    if (!opts.skipPersist) saveViewState();
  }

  // --- Study Reports & Calendar Drawer State & Controllers ---
  const MAX_DAILY_STUDY_SECONDS = 18 * 3600; // 64,800s (18 hours/day ceiling)

  function clampDailyStudySeconds(seconds) {
    const num = Number(seconds);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.min(MAX_DAILY_STUDY_SECONDS, Math.floor(num));
  }

  function ensureChartScaleHint(cardEl, className, text) {
    if (!cardEl) return;
    let el = cardEl.querySelector(`.${className}`);
    if (!el) {
      el = document.createElement("div");
      el.className = className;
      el.setAttribute("aria-hidden", "true");
      cardEl.appendChild(el);
    }
    if (el.textContent !== text) el.textContent = text;
  }

  function getLocalStudyDateKey(dateObj = new Date()) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function parseStudyDateKey(dateKey) {
    const parts = String(dateKey || "").split("-").map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return new Date();
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function shiftStudyDateKey(dateKey, deltaDays) {
    const dt = parseStudyDateKey(dateKey);
    dt.setDate(dt.getDate() + deltaDays);
    return getLocalStudyDateKey(dt);
  }

  function getStudyWeekBounds(dateKey) {
    const dt = parseStudyDateKey(dateKey);
    const dow = dt.getDay(); // 0=Sun..6=Sat
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const start = new Date(dt);
    start.setDate(dt.getDate() + diffToMon);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { start: getLocalStudyDateKey(start), end: getLocalStudyDateKey(end) };
  }

  function getLocalStudyDailyMap() {
    const uid = currentUser?.userId || "guest";
    const prefix = `jamming_study_v1:${uid}:`;
    const map = {};
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(prefix)) continue;
        const dateKey = k.slice(prefix.length);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) continue;
        const parsed = JSON.parse(localStorage.getItem(k) || "null");
        const total = Array.isArray(parsed?.subjects)
          ? parsed.subjects.reduce((sum, s) => sum + Math.max(0, Math.floor(Number(s?.seconds) || 0)), 0)
          : 0;
        if (total > 0) map[dateKey] = total;
      }
    } catch (_) {}
    const todayKey = getLocalStudyDateKey();
    if (typeof getTotalDailyStudySeconds === "function") {
      try {
        const liveToday = Math.max(0, Math.floor(Number(getTotalDailyStudySeconds()) || 0));
        if (liveToday > (map[todayKey] || 0)) map[todayKey] = liveToday;
      } catch (_) {}
    }
    return map;
  }

  function computeLocalStudyStreak(dailyMap, todayKey = getLocalStudyDateKey()) {
    let cursor = todayKey;
    if ((dailyMap[cursor] || 0) <= 0) {
      cursor = shiftStudyDateKey(todayKey, -1);
    }
    let streak = 0;
    for (let i = 0; i < 400; i += 1) {
      if ((dailyMap[cursor] || 0) > 0) {
        streak += 1;
        cursor = shiftStudyDateKey(cursor, -1);
      } else {
        break;
      }
    }
    return streak;
  }

  function formatReportHms(totalSeconds) {
    const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  let hubReportsMode = "day";
  let hubReportsSelectedDate = getLocalStudyDateKey();
  let hubReportsSelectedUserId = "";
  let hubReportsViewMonth = {
    year: new Date().getFullYear(),
    month: new Date().getMonth(),
  };
  let hubReportsViewYear = new Date().getFullYear();
  let hubReportsServerData = null;
  let hubReportsRefreshTimer = null;
  let hubReportsWeekTooltipEl = null;
  let hubReportsWeekTipAnchor = null;
  let hubReportsWeekTipPinned = false;
  let hubReportsWeekBuckets = [];
  let hubReportsMonthBuckets = [];

  const REPORT_MONTH_INITIALS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
  const REPORT_MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];

  function computeYearTwelveMonths(year, dailyMap, serverMonthlyTotals = null) {
    const prefix = `${year}-`;
    const localTotals = new Array(12).fill(0);
    Object.entries(dailyMap || {}).forEach(([k, v]) => {
      if (!k.startsWith(prefix)) return;
      const mIdx = Number(k.slice(5, 7)) - 1;
      if (mIdx >= 0 && mIdx < 12) {
        localTotals[mIdx] += clampDailyStudySeconds(v);
      }
    });
    return REPORT_MONTH_INITIALS.map((shortLabel, idx) => {
      const daysInMonth = new Date(year, idx + 1, 0).getDate();
      const monthMaxSec = daysInMonth * MAX_DAILY_STUDY_SECONDS;
      const serverVal =
        Array.isArray(serverMonthlyTotals) && serverMonthlyTotals.length === 12
          ? Math.max(0, Math.min(monthMaxSec, Math.floor(Number(serverMonthlyTotals[idx]) || 0)))
          : 0;
      const totalSec = Math.min(monthMaxSec, Math.max(localTotals[idx], serverVal));
      return {
        idx,
        shortLabel,
        fullLabel: `${REPORT_MONTH_NAMES[idx]} ${year}`,
        daysInMonth,
        maxSeconds: monthMaxSec,
        totalSec,
      };
    });
  }

  function showReportsMonthTooltip(barBtn, bucket, { pinned = false } = {}) {
    if (!barBtn || !bucket) return;
    const el = ensureReportsWeekTooltipEl();
    const detailText =
      bucket.totalSec > 0
        ? `${bucket.fullLabel} — ${formatShortStudyDuration(bucket.totalSec)}`
        : `${bucket.fullLabel} — No study recorded`;
    el.innerHTML = `<div class="hub-reports-week-tip-dates">${escapeHtml(detailText)}</div>`;
    hubReportsWeekTipAnchor?.classList.remove("is-hovered");
    hubReportsWeekTipAnchor = barBtn;
    hubReportsWeekTipAnchor.classList.add("is-hovered");
    hubReportsWeekTipPinned = pinned;
    el.hidden = false;
    const rect = barBtn.getBoundingClientRect();
    const tipW = el.offsetWidth || 180;
    const tipH = el.offsetHeight || 38;
    const left = Math.max(12, Math.min(window.innerWidth - tipW - 12, rect.left + rect.width / 2 - tipW / 2));
    let tipTop = rect.top - tipH - 8;
    if (tipTop < 12) tipTop = Math.min(window.innerHeight - tipH - 12, rect.bottom + 8);
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(tipTop)}px`;
    requestAnimationFrame(() => {
      if (hubReportsWeekTipAnchor === barBtn && !el.hidden) {
        el.classList.add("is-visible");
      }
    });
  }

  function formatShortStudyDuration(totalSeconds) {
    const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
    if (m > 0) return `0h ${String(m).padStart(2, "0")}m`;
    return `${sec}s`;
  }

  function computeMonthFiveWeeks(year, month, dailyMap) {
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const defs = [
      { label: "W1", start: 1, end: 7 },
      { label: "W2", start: 8, end: 14 },
      { label: "W3", start: 15, end: 21 },
      { label: "W4", start: 22, end: 28 },
      { label: "W5", start: 29, end: daysInMonth },
    ];
    return defs.map((def, idx) => {
      let totalSec = 0;
      const activeDates = [];
      const dayCount = Math.max(0, def.end - def.start + 1);
      for (let d = def.start; d <= def.end; d += 1) {
        const dt = new Date(year, month, d);
        const key = getLocalStudyDateKey(dt);
        const sec = clampDailyStudySeconds(dailyMap?.[key]);
        if (sec > 0) {
          totalSec += sec;
          activeDates.push({
            dateKey: key,
            label: dt.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
            seconds: sec,
          });
        }
      }
      const maxSeconds = Math.max(1, dayCount) * MAX_DAILY_STUDY_SECONDS;
      const startLabel = new Date(year, month, def.start).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
      const endLabel = new Date(year, month, def.end).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
      return {
        idx,
        label: def.label,
        dayCount,
        maxSeconds,
        rangeText: def.start === def.end ? startLabel : `${startLabel} – ${endLabel}`,
        totalSec: Math.min(maxSeconds, totalSec),
        activeDates,
      };
    });
  }

  function ensureReportsWeekTooltipEl() {
    if (hubReportsWeekTooltipEl && document.body.contains(hubReportsWeekTooltipEl)) {
      return hubReportsWeekTooltipEl;
    }
    const el = document.createElement("div");
    el.id = "hub-reports-week-tooltip";
    el.className = "hub-reports-week-tooltip";
    el.setAttribute("role", "tooltip");
    el.hidden = true;
    document.body.appendChild(el);
    hubReportsWeekTooltipEl = el;
    return el;
  }

  function hideReportsWeekTooltip() {
    hubReportsWeekTipPinned = false;
    hubReportsWeekTipAnchor?.classList.remove("is-hovered");
    hubReportsWeekTipAnchor = null;
    if (!hubReportsWeekTooltipEl) return;
    hubReportsWeekTooltipEl.classList.remove("is-visible");
    hubReportsWeekTooltipEl.hidden = true;
  }

  function showReportsWeekTooltip(barBtn, bucket, { pinned = false } = {}) {
    if (!barBtn || !bucket) return;
    const el = ensureReportsWeekTooltipEl();
    const datesText =
      bucket.activeDates.length > 0
        ? bucket.activeDates.map((d) => `${d.label} (${formatShortStudyDuration(d.seconds)})`).join(", ")
        : "No study recorded";
    el.innerHTML = `
      <div class="hub-reports-week-tip-head">${escapeHtml(`${bucket.label} · ${bucket.rangeText}`)}</div>
      <div class="hub-reports-week-tip-dates">${escapeHtml(datesText)}</div>
    `;
    hubReportsWeekTipAnchor?.classList.remove("is-hovered");
    hubReportsWeekTipAnchor = barBtn;
    hubReportsWeekTipAnchor.classList.add("is-hovered");
    hubReportsWeekTipPinned = pinned;
    el.hidden = false;
    const rect = barBtn.getBoundingClientRect();
    const tipW = el.offsetWidth || 200;
    const tipH = el.offsetHeight || 54;
    let left = Math.max(12, Math.min(window.innerWidth - tipW - 12, rect.left + rect.width / 2 - tipW / 2));
    let tipTop = rect.top - tipH - 8;
    if (tipTop < 12) tipTop = Math.min(window.innerHeight - tipH - 12, rect.bottom + 8);
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(tipTop)}px`;
    requestAnimationFrame(() => {
      if (hubReportsWeekTipAnchor === barBtn && !el.hidden) {
        el.classList.add("is-visible");
      }
    });
  }

  function triggerReportsPanelSlide(direction) {
    if (!hubReportsPanel) return;
    hubReportsPanel.classList.remove("is-slide-next", "is-slide-prev");
    void hubReportsPanel.offsetWidth;
    if (direction === "next") hubReportsPanel.classList.add("is-slide-next");
    else if (direction === "prev") hubReportsPanel.classList.add("is-slide-prev");
  }

  function setHubReportsMode(nextMode) {
    const order = ["day", "week", "month"];
    const valid = order.includes(nextMode) ? nextMode : "day";
    const prevIdx = order.indexOf(hubReportsMode);
    const nextIdx = order.indexOf(valid);
    if (valid === hubReportsMode) return;
    hubReportsMode = valid;
    if (hubReportsTabs) {
      hubReportsTabs.style.setProperty("--tab-idx", String(nextIdx));
      hubReportsTabs.querySelectorAll("[data-report-mode]").forEach((btn) => {
        const active = btn.dataset.reportMode === valid;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-selected", String(active));
      });
    }
    triggerReportsPanelSlide(nextIdx >= prevIdx ? "next" : "prev");
    hideReportsWeekTooltip();
    renderHubReportsUI();
    fetchHubStudyReports();
    saveViewState();
  }

  function stepHubReportsMonth(deltaMonths) {
    const dt = new Date(hubReportsViewMonth.year, hubReportsViewMonth.month + deltaMonths, 1);
    hubReportsViewMonth = { year: dt.getFullYear(), month: dt.getMonth() };
    hubReportsSelectedDate = getLocalStudyDateKey(dt);
    triggerReportsPanelSlide(deltaMonths >= 0 ? "next" : "prev");
    hideReportsWeekTooltip();
    renderHubReportsUI();
    fetchHubStudyReports();
  }

  function stepHubReportsYear(deltaYears) {
    hubReportsViewYear = Math.max(2000, Math.min(2100, hubReportsViewYear + deltaYears));
    triggerReportsPanelSlide(deltaYears >= 0 ? "next" : "prev");
    hideReportsWeekTooltip();
    renderHubReportsUI();
    fetchHubStudyReports();
  }

  function stepHubReportsPeriod(direction) {
    const step = direction < 0 ? -1 : 1;
    const dt = parseStudyDateKey(hubReportsSelectedDate);
    if (hubReportsMode === "day") {
      dt.setDate(dt.getDate() + step);
    } else if (hubReportsMode === "week") {
      dt.setDate(dt.getDate() + step * 7);
    } else {
      dt.setDate(1);
      dt.setMonth(dt.getMonth() + step);
    }
    hubReportsSelectedDate = getLocalStudyDateKey(dt);
    hubReportsViewMonth = { year: dt.getFullYear(), month: dt.getMonth() };
    triggerReportsPanelSlide(step > 0 ? "next" : "prev");
    renderHubReportsUI();
    fetchHubStudyReports();
  }

  function renderHubReportsUI() {
    if (!hubDrawerReports) return;
    const todayKey = getLocalStudyDateKey();
    const localMap = getLocalStudyDailyMap();
    const selfServerMap = hubReportsServerData?.myDailyMap || {};
    const selfMergedMap = { ...selfServerMap };
    Object.entries(localMap).forEach(([k, v]) => {
      selfMergedMap[k] = Math.max(selfMergedMap[k] || 0, v);
    });

    const modeIdx = hubReportsMode === "week" ? 1 : hubReportsMode === "month" ? 2 : 0;
    if (hubReportsTabs) {
      hubReportsTabs.style.setProperty("--tab-idx", String(modeIdx));
      hubReportsTabs.querySelectorAll("[data-report-mode]").forEach((btn) => {
        const active = btn.dataset.reportMode === hubReportsMode;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-selected", String(active));
      });
    }

    // Build member list (server data merged with live local room participants)
    const serverMembers = Array.isArray(hubReportsServerData?.members)
      ? hubReportsServerData.members
      : [];
    const serverRangeMatches =
      hubReportsServerData &&
      hubReportsServerData.mode === hubReportsMode &&
      hubReportsServerData.dateKey === hubReportsSelectedDate;
    const participants = Array.isArray(currentRoomState?.participants)
      ? currentRoomState.participants
      : currentUser
      ? [currentUser]
      : [];

    const memberById = new Map();
    participants.forEach((p) => {
      const uid = String(p?.userId || "");
      if (!uid) return;
      memberById.set(uid, {
        userId: uid,
        fullName: String(p.fullName || "Jammer").trim() || "Jammer",
        profilePic: String(p.profilePic || "img/dev.jpg"),
        isSelf: Boolean(currentUser?.userId && uid === currentUser.userId),
        isStudying: false,
        seconds: 0,
        streak: 0,
        dailyMap: {},
      });
    });
    serverMembers.forEach((m) => {
      const uid = String(m?.userId || "");
      if (!uid) return;
      const prev = memberById.get(uid);
      memberById.set(uid, {
        userId: uid,
        fullName: String(m.fullName || prev?.fullName || "Jammer").trim() || "Jammer",
        profilePic: String(m.profilePic || prev?.profilePic || "img/dev.jpg"),
        isSelf: Boolean(m.isSelf || (currentUser?.userId && uid === currentUser.userId)),
        isStudying: Boolean(m.isStudying),
        seconds: serverRangeMatches ? Math.max(0, Math.floor(Number(m.seconds) || 0)) : 0,
        streak: Math.max(0, Math.floor(Number(m.streak) || 0)),
        dailyMap: m.dailyMap && typeof m.dailyMap === "object" ? { ...m.dailyMap } : prev?.dailyMap || {},
        monthlyTotals: Array.isArray(m.monthlyTotals) ? m.monthlyTotals : null,
      });
    });

    const selfId = currentUser?.userId || "self";
    const selfEntry = memberById.get(selfId) || {
      userId: selfId,
      fullName: String(currentUser?.fullName || "You").trim() || "You",
      profilePic: String(currentUser?.profilePic || "img/dev.jpg"),
      isSelf: true,
      isStudying: false,
      seconds: 0,
      streak: 0,
      dailyMap: {},
    };
    selfEntry.dailyMap = { ...selfEntry.dailyMap, ...selfMergedMap };
    selfEntry.streak = Math.max(
      Number(hubReportsServerData?.myStreak) || 0,
      selfEntry.streak,
      computeLocalStudyStreak(selfEntry.dailyMap, todayKey)
    );
    memberById.set(selfId, selfEntry);

    // Fold live today seconds for every active studying member
    if (typeof getMemberLiveSeconds === "function") {
      memberById.forEach((m, uid) => {
        try {
          if (m.isSelf) {
            m.isStudying = Boolean(typeof studyIsStudying !== "undefined" && studyIsStudying);
            const liveToday = Math.max(0, Math.floor(Number(getTotalDailyStudySeconds?.()) || 0));
            if (liveToday > (m.dailyMap[todayKey] || 0)) m.dailyMap[todayKey] = liveToday;
          } else if (typeof studyRemoteStates !== "undefined") {
            const r = studyRemoteStates.get(uid);
            if (r) {
              m.isStudying = Boolean(r.isStudying);
              const liveToday = Math.max(0, Math.floor(Number(getMemberLiveSeconds(uid)) || 0));
              if (liveToday > (m.dailyMap[todayKey] || 0)) m.dailyMap[todayKey] = liveToday;
            }
          }
          m.streak = Math.max(m.streak, computeLocalStudyStreak(m.dailyMap, todayKey));
        } catch (_) {}
      });
    }

    // Resolve selected member (defaults to You)
    if (!hubReportsSelectedUserId || !memberById.has(hubReportsSelectedUserId)) {
      hubReportsSelectedUserId = selfId;
    }
    const selectedMember = memberById.get(hubReportsSelectedUserId) || selfEntry;
    const activeDailyMap = selectedMember.dailyMap || {};
    const activeStreak = selectedMember.streak || 0;

    if (hubReportsStreakCount) hubReportsStreakCount.textContent = String(activeStreak);
    if (hubReportsStreakPill) {
      const ownerLabel = selectedMember.isSelf ? "Your" : `${selectedMember.fullName}'s`;
      hubReportsStreakPill.title = `${ownerLabel} ${activeStreak} consecutive study day${activeStreak === 1 ? "" : "s"}`;
      hubReportsStreakPill.setAttribute("aria-label", `${ownerLabel} ${activeStreak} day study streak`);
    }
    if (hubReportsViewingChip) {
      hubReportsViewingChip.textContent = selectedMember.isSelf
        ? "Viewing: You"
        : `Viewing: ${selectedMember.fullName}`;
    }

    // Calendar month label
    const viewDate = new Date(hubReportsViewMonth.year, hubReportsViewMonth.month, 1);
    const monthLabel = viewDate.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    if (hubReportsCalLabel) hubReportsCalLabel.textContent = monthLabel;
    if (hubReportsWeekChartLabel) hubReportsWeekChartLabel.textContent = monthLabel;

    // Compute selected period range
    let rangeStart = hubReportsSelectedDate;
    let rangeEnd = hubReportsSelectedDate;
    let rangeLabel = "";
    const selDt = parseStudyDateKey(hubReportsSelectedDate);
    if (hubReportsMode === "week") {
      const wb = getStudyWeekBounds(hubReportsSelectedDate);
      rangeStart = wb.start;
      rangeEnd = wb.end;
      rangeLabel = monthLabel;
    } else if (hubReportsMode === "month") {
      const ms = new Date(selDt.getFullYear(), selDt.getMonth(), 1);
      const me = new Date(selDt.getFullYear(), selDt.getMonth() + 1, 0);
      rangeStart = getLocalStudyDateKey(ms);
      rangeEnd = getLocalStudyDateKey(me);
      rangeLabel = ms.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    } else {
      rangeLabel =
        hubReportsSelectedDate === todayKey
          ? "Today"
          : selDt.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    }

    // Compute member totals for selected range from each member's dailyMap
    memberById.forEach((m) => {
      let rangeSum = 0;
      Object.entries(m.dailyMap || {}).forEach(([k, v]) => {
        if (k >= rangeStart && k <= rangeEnd) rangeSum += clampDailyStudySeconds(v);
      });
      m.seconds = Math.max(clampDailyStudySeconds(m.seconds), rangeSum);
    });

    const isWeekMode = hubReportsMode === "week";
    const isMonthMode = hubReportsMode === "month";
    const isDayMode = !isWeekMode && !isMonthMode;
    if (hubReportsCalCard) hubReportsCalCard.hidden = !isDayMode;
    if (hubReportsWeekChartCard) hubReportsWeekChartCard.hidden = !isWeekMode;
    if (hubReportsMonthChartCard) hubReportsMonthChartCard.hidden = !isMonthMode;
    if (hubReportsMonthChartLabel) hubReportsMonthChartLabel.textContent = String(hubReportsViewYear);

    if (isWeekMode) {
      hubReportsWeekBuckets = computeMonthFiveWeeks(
        hubReportsViewMonth.year,
        hubReportsViewMonth.month,
        activeDailyMap
      );
      if (hubReportsWeekBars) {
        hubReportsWeekBars.innerHTML = hubReportsWeekBuckets
          .map((b) => {
            const bucketMaxSec = Math.max(1, b.dayCount || 7) * MAX_DAILY_STUDY_SECONDS;
            const rawPct = b.totalSec > 0 ? Math.min(100, (b.totalSec / bucketMaxSec) * 100) : 0;
            const pct = b.totalSec > 0 ? Math.max(2, Number(rawPct.toFixed(2))) : 0;
            const valText = b.totalSec > 0 ? formatShortStudyDuration(b.totalSec).replace("0h ", "") : "";
            return `
              <button type="button" class="hub-reports-week-col${b.totalSec > 0 ? " is-active" : ""}" data-week-idx="${b.idx}" aria-label="${escapeHtml(
                `${b.label}: ${b.totalSec > 0 ? formatShortStudyDuration(b.totalSec) : "No study recorded"}`
              )}">
                <span class="hub-reports-week-col-val">${escapeHtml(valText)}</span>
                <span class="hub-reports-week-track">
                  <span class="hub-reports-week-fill" data-target-h="${pct}" style="height:${pct}%"></span>
                </span>
                <span class="hub-reports-week-label">${b.label}</span>
              </button>
            `;
          })
          .join("");
      }
      ensureChartScaleHint(hubReportsWeekChartCard, "hub-reports-scale-hint", "Scale: Max 18h/day (126h per 7d week)");
    } else if (isMonthMode) {
      const serverYearMatches = Number(hubReportsServerData?.year) === hubReportsViewYear;
      hubReportsMonthBuckets = computeYearTwelveMonths(
        hubReportsViewYear,
        activeDailyMap,
        serverYearMatches ? selectedMember.monthlyTotals : null
      );
      if (hubReportsMonthBars) {
        hubReportsMonthBars.innerHTML = hubReportsMonthBuckets
          .map((b) => {
            const active = b.totalSec > 0;
            const monthMaxSec = (b.daysInMonth || new Date(hubReportsViewYear, b.idx + 1, 0).getDate()) * MAX_DAILY_STUDY_SECONDS;
            const rawPct = active ? Math.min(100, (b.totalSec / monthMaxSec) * 100) : 0;
            const pct = active ? Math.max(2, Number(rawPct.toFixed(2))) : 0;
            const heightStyle = active ? `height:${pct}%` : "height:0%";
            return `
              <button type="button" class="hub-reports-month-col${active ? " is-active" : ""}" data-month-idx="${b.idx}" aria-label="${escapeHtml(
                `${b.fullLabel}: ${active ? formatShortStudyDuration(b.totalSec) : "No study recorded"}`
              )}">
                <span class="hub-reports-month-track">
                  <span class="hub-reports-month-fill" style="${heightStyle}"></span>
                </span>
                <span class="hub-reports-month-label">${b.shortLabel}</span>
              </button>
            `;
          })
          .join("");
      }
      ensureChartScaleHint(hubReportsMonthChartCard, "hub-reports-scale-hint", "Scale: Max 18h/day (days × 18h/mo)");
    } else if (hubReportsCalGrid) {
      const firstOfMonth = new Date(hubReportsViewMonth.year, hubReportsViewMonth.month, 1);
      const firstDow = firstOfMonth.getDay();
      const leadingDays = firstDow === 0 ? 6 : firstDow - 1;
      const daysInMonth = new Date(hubReportsViewMonth.year, hubReportsViewMonth.month + 1, 0).getDate();
      const totalCells = Math.ceil((leadingDays + daysInMonth) / 7) * 7;
      const cells = [];

      for (let i = 0; i < totalCells; i += 1) {
        const dt = new Date(hubReportsViewMonth.year, hubReportsViewMonth.month, 1 - leadingDays + i);
        const key = getLocalStudyDateKey(dt);
        const isOutside = dt.getMonth() !== hubReportsViewMonth.month;
        const isToday = key === todayKey;
        const isSelected = key === hubReportsSelectedDate;
        const hasStudy = (activeDailyMap[key] || 0) > 0;
        const cls = [
          "hub-reports-cal-cell",
          isOutside ? "is-outside" : "",
          isToday ? "is-today" : "",
          isSelected ? "is-selected" : "",
          hasStudy ? "has-study" : "",
        ]
          .filter(Boolean)
          .join(" ");
        cells.push(
          `<button type="button" class="${cls}" data-report-date="${key}" aria-label="${escapeHtml(
            dt.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })
          )}">${dt.getDate()}</button>`
        );
      }
      hubReportsCalGrid.innerHTML = cells.join("");
    }

    const sortedMembers = Array.from(memberById.values()).sort((a, b) => {
      if (b.seconds !== a.seconds) return b.seconds - a.seconds;
      if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
      return a.fullName.localeCompare(b.fullName);
    });
    const maxSec = Math.max(0, ...sortedMembers.map((m) => Number(m.seconds) || 0));

    if (hubReportsMembersCount) hubReportsMembersCount.textContent = String(sortedMembers.length);

    if (hubReportsMembers) {
      hubReportsMembers.innerHTML = sortedMembers
        .map((m) => {
          const pct =
            maxSec > 0 && m.seconds > 0
              ? Math.max(4, Math.min(100, Math.round((m.seconds / maxSec) * 100)))
              : 0;
          const avatarSrc = resolveAssetSrc(m.profilePic, "img/dev.jpg");
          const youTag = m.isSelf ? '<span class="hub-reports-you-tag">You</span>' : "";
          const liveDot = m.isStudying ? '<span class="hub-reports-live-dot" title="Studying now"></span>' : "";
          const isSelected = m.userId === selectedMember.userId;
          return `
            <button type="button" class="hub-reports-member-row${m.isSelf ? " is-self" : ""}${
              isSelected ? " is-selected-member" : ""
            }" data-report-member-id="${escapeHtml(m.userId)}" aria-pressed="${isSelected}">
              <div class="hub-reports-member-top">
                <span class="hub-reports-member-avatar-wrap">
                  <img class="hub-reports-member-avatar" src="${escapeHtml(avatarSrc)}" alt="" />
                  ${liveDot}
                </span>
                <span class="hub-reports-member-name">${escapeHtml(m.fullName)}${youTag}</span>
                <span class="hub-reports-member-time">${formatReportHms(m.seconds)}</span>
              </div>
              <div class="hub-reports-member-track">
                <div class="hub-reports-member-bar" style="width:${pct}%"></div>
              </div>
            </button>
          `;
        })
        .join("");
    }
  }

  let hubReportsFetchSeq = 0;
  async function fetchHubStudyReports() {
    if (!activeRoomCode) {
      renderHubReportsUI();
      return;
    }
    const seq = ++hubReportsFetchSeq;
    const mode = hubReportsMode;
    const dateKey = hubReportsSelectedDate;
    const todayKey = getLocalStudyDateKey();
    const year = hubReportsViewYear;
    try {
      const res = await fetch(
        `/api/rooms/${encodeURIComponent(activeRoomCode)}/study-reports?mode=${encodeURIComponent(
          mode
        )}&date=${encodeURIComponent(dateKey)}&today=${encodeURIComponent(todayKey)}&year=${encodeURIComponent(
          year
        )}`,
        { credentials: "same-origin" }
      );
      if (seq !== hubReportsFetchSeq || !res.ok) return;
      const data = await res.json();
      if (seq !== hubReportsFetchSeq || !data?.ok) return;
      hubReportsServerData = data;
      renderHubReportsUI();
    } catch (_) {}
  }

  function scheduleHubReportsRefresh(delayMs = 450) {
    if (hubActiveLeftDrawer !== "reports") return;
    clearTimeout(hubReportsRefreshTimer);
    hubReportsRefreshTimer = setTimeout(() => {
      hubReportsRefreshTimer = null;
      fetchHubStudyReports();
    }, delayMs);
  }

  function syncStudyLogToServer(totalDailySeconds, useRest = false, dateKeyOverride = null) {
    if (!currentUser?.userId) return;
    const safeSec = clampDailyStudySeconds(totalDailySeconds);
    if (safeSec <= 0) return;
    const dateKey =
      typeof dateKeyOverride === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateKeyOverride)
        ? dateKeyOverride
        : getLocalStudyDateKey();
    const roomId = activeRoomCode || "";
    if (roomId) {
      socket.emit("study-log-sync", {
        roomId,
        dateKey,
        totalDailySeconds: safeSec,
      });
    }
    if (useRest) {
      fetch("/api/study/log", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dateKey, totalDailySeconds: safeSec, roomCode: roomId || undefined }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.ok && hubActiveLeftDrawer === "reports") {
            scheduleHubReportsRefresh(200);
          }
        })
        .catch(() => {});
    }
  }

  function setHubChatOpen(open, opts = {}) {
    const next = Boolean(open);
    if (next && isCompactHubViewport() && !opts.skipCloseOthers) {
      if (hubIsStudyOpen) {
        setHubStudyOpen(false, { preserveSession: true, skipCloseOthers: true, skipPersist: true });
      }
      if (hubActiveLeftDrawer) {
        setHubLeftDrawer(null, false, { skipCloseOthers: true, skipPersist: true });
      }
    }
    hubIsChatOpen = next;
    section2?.classList.toggle("hub-chat-open", hubIsChatOpen);
    hubDockChatBtn?.classList.toggle("is-active", hubIsChatOpen);
    hubDockChatBtn?.setAttribute("aria-pressed", String(hubIsChatOpen));
    if (hubIsChatOpen) {
      hubLastFocusedPanel = "chat";
      hubChatUnreadCount = 0;
      roomChatHasUnread = false;
      updateHubChatBadge();
      if (!isRestoringViewState) {
        setTimeout(() => chatInput?.focus(), 80);
      }
    } else if (hubLastFocusedPanel === "chat") {
      hubLastFocusedPanel = hubIsStudyOpen ? "study" : hubActiveLeftDrawer || null;
    }
    updateHubCenterTasksVisibility();
    if (!opts.skipPersist) saveViewState();
  }

  function setHubStudyOpen(open, opts = {}) {
    const next = Boolean(open) && !isCompactMovieOnlyViewport();
    if (next && isCompactHubViewport() && !opts.skipCloseOthers) {
      if (hubActiveLeftDrawer) {
        setHubLeftDrawer(null, false, { skipCloseOthers: true, skipPersist: true });
      }
      if (hubIsChatOpen) {
        setHubChatOpen(false, { skipCloseOthers: true, skipPersist: true });
      }
    }
    hubIsStudyOpen = next;
    hubDockStudyBtn?.classList.toggle("is-active", hubIsStudyOpen);
    hubDockStudyBtn?.setAttribute("aria-pressed", String(hubIsStudyOpen));
    if (roomHubStudyHook) {
      roomHubStudyHook.hidden = !hubIsStudyOpen;
      roomHubStudyHook.setAttribute("aria-hidden", hubIsStudyOpen ? "false" : "true");
    }
    if (hubIsStudyOpen) {
      hubLastFocusedPanel = "study";
      if (!isCompactHubViewport() && !opts.skipAutoOpen) {
        setHubLeftDrawer("reports", true, { skipPersist: true });
        setHubChatOpen(true, { skipPersist: true });
      }
    } else {
      if (hubLastFocusedPanel === "study") {
        hubLastFocusedPanel = hubIsChatOpen ? "chat" : hubActiveLeftDrawer || null;
      }
      if (!isCompactHubViewport() && !opts.skipCloseOthers && hubActiveLeftDrawer === "reports") {
        setHubLeftDrawer(null, false, { skipPersist: true });
      }
    }
    updateHubCenterTasksVisibility();
    window.dispatchEvent(
      new CustomEvent("jamming:hub-study-toggle", {
        detail: {
          open: hubIsStudyOpen,
          roomCode: activeRoomCode,
          hookEl: roomHubStudyHook,
          preserveSession: Boolean(opts.preserveSession),
        },
      })
    );
    if (!opts.skipPersist) saveViewState();
  }

  // --- Room Hub Background & Settings Sync ---
  function applyHubBackground(bgValue) {
    if (!roomHubBgEl) return;
    const raw = typeof bgValue === "string" ? bgValue.trim() : "";
    const isDefault =
      !raw || raw === "/img/image_0aee1e.jpg" || raw === "img/image_0aee1e.jpg";
    if (isDefault) {
      hubSelectedBg = "";
      roomHubBgEl.style.background = "";
      roomHubBgEl.style.backgroundImage = "";
      roomHubBgEl.classList.remove("has-custom-bg");
    } else if (HUB_BG_PRESETS[raw]) {
      hubSelectedBg = raw;
      roomHubBgEl.style.backgroundImage = "";
      roomHubBgEl.style.background = HUB_BG_PRESETS[raw];
      roomHubBgEl.classList.add("has-custom-bg");
    } else if (/^(?:https?:\/\/|data:image\/)/i.test(raw)) {
      hubSelectedBg = raw;
      roomHubBgEl.style.background = "";
      roomHubBgEl.style.backgroundImage = `linear-gradient(rgba(6, 6, 14, 0.42), rgba(6, 6, 14, 0.54)), url("${raw.replace(/"/g, '\\"')}")`;
      roomHubBgEl.classList.add("has-custom-bg");
    } else {
      // Unknown/removed legacy preset falls back cleanly to default /img/image_0aee1e.jpg
      hubSelectedBg = "";
      roomHubBgEl.style.background = "";
      roomHubBgEl.style.backgroundImage = "";
      roomHubBgEl.classList.remove("has-custom-bg");
    }
    hubBgPresetsEl?.querySelectorAll(".hub-bg-swatch").forEach((sw) => {
      sw.classList.toggle("is-selected", sw.dataset.hubBg === hubSelectedBg);
    });
    if (typeof syncLightDefaultBgState === "function") syncLightDefaultBgState();
  }

  function showHubSettingsFeedback(msg, isError = false) {
    if (!hubSettingsFeedback) return;
    clearTimeout(hubFeedbackTimer);
    hubSettingsFeedback.textContent = msg || "";
    hubSettingsFeedback.classList.toggle("is-error", Boolean(isError));
    if (msg) {
      hubFeedbackTimer = setTimeout(() => {
        if (hubSettingsFeedback.textContent === msg) hubSettingsFeedback.textContent = "";
      }, 3200);
    }
  }

  function populateHubSettingsForm() {
    if (!currentRoomState) return;
    const isHost = Boolean(currentUser?.userId && currentRoomState.ownerId === currentUser.userId);
    if (hubSettingsLockBtn) {
      const locked = currentRoomState.isLocked !== false;
      hubSettingsLockBtn.disabled = !isHost;
      hubSettingsLockBtn.classList.toggle("is-locked", locked);
      hubSettingsLockBtn.classList.toggle("is-unlocked", !locked);
      hubSettingsLockBtn.setAttribute("aria-pressed", String(locked));
      hubSettingsLockBtn.setAttribute(
        "title",
        !isHost ? (locked ? "Room is locked (host only)" : "Room is open (host only)") : locked ? "Unlock room" : "Lock room"
      );
      hubSettingsLockBtn.setAttribute("aria-label", locked ? "Unlock room" : "Lock room");
    }
    if (hubSettingsNameInput) {
      if (document.activeElement !== hubSettingsNameInput) {
        hubSettingsNameInput.value = String(currentRoomState.roomName || "");
      }
      hubSettingsNameInput.disabled = !isHost;
    }
    if (hubSettingsNameHint) hubSettingsNameHint.hidden = isHost;
    if (hubSettingsDescInput && document.activeElement !== hubSettingsDescInput) {
      hubSettingsDescInput.value = String(currentRoomState.roomDescription || "");
    }
    if (hubSettingsBgUrl && document.activeElement !== hubSettingsBgUrl) {
      const bg = String(currentRoomState.hubBackground || "");
      hubSettingsBgUrl.value = bg.startsWith("http") ? bg : "";
    }
    applyHubBackground(currentRoomState.hubBackground || "");
  }

  function emitHubSettingsUpdate(payload, feedbackText = "Saved & synced live.") {
    if (!activeRoomCode) return;
    socket.emit("room-hub-update", { roomCode: activeRoomCode, ...payload }, (ack) => {
      if (!ack?.ok) {
        showHubSettingsFeedback(ack?.error || "Could not update room.", true);
        return;
      }
      showHubSettingsFeedback(feedbackText, false);
    });
  }

  // --- Today's Tasks (3-stage drag/drop + tag composer + synced center view) ---
  const HUB_TASK_TAG_COLORS = {
    study: "#a498ff",
    work: "#60a5fa",
    reading: "#34d399",
    urgent: "#f87171",
    personal: "#fbbf24",
  };
  let hubSelectedTaskTag = "";
  let hubSelectedTaskTagColor = "";
  let hubDraggingTaskId = "";
  let hubOpenTaskMenuId = null;
  let hubTaskMenuPortalEl = null;

  function getTaskTagColor(tag, explicitColor = "") {
    if (explicitColor) return explicitColor;
    const key = String(tag || "").trim().toLowerCase();
    return HUB_TASK_TAG_COLORS[key] || "#a498ff";
  }

  function normalizeHubTask(t) {
    const status =
      t.status === "todo" || t.status === "in_progress" || t.status === "done"
        ? t.status
        : t.done
        ? "done"
        : "in_progress";
    const tag = String(t.tag || "").trim().slice(0, 20);
    return {
      id: String(t.id || `tsk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`),
      text: String(t.text || "").trim().slice(0, 120),
      status,
      done: status === "done",
      priority: t.priority === "high" || t.priority === "low" ? t.priority : "medium",
      tag,
      tagColor: tag ? getTaskTagColor(tag, t.tagColor) : "",
    };
  }

  function getHubTasksStorageKey() {
    const uid = currentUser?.userId || "guest";
    const rc = activeRoomCode || "lobby";
    const dayKey = new Date().toISOString().slice(0, 10);
    return `jamming_hub_tasks:${uid}:${rc}:${dayKey}`;
  }

  function loadHubTasks() {
    try {
      const raw = localStorage.getItem(getHubTasksStorageKey());
      const parsed = raw ? JSON.parse(raw) : [];
      hubTasks = Array.isArray(parsed)
        ? parsed.filter((t) => t && typeof t.text === "string").map(normalizeHubTask)
        : [];
    } catch (_) {
      hubTasks = [];
    }
    renderHubTasksUI();
  }

  function saveHubTasks() {
    try {
      localStorage.setItem(getHubTasksStorageKey(), JSON.stringify(hubTasks));
    } catch (_) {}
  }

  function addHubTask(rawText, { priority = "medium", tag = "", tagColor = "", status = "todo" } = {}) {
    const text = String(rawText || "").trim().slice(0, 120);
    if (!text) return null;
    const task = normalizeHubTask({
      id: `tsk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      text,
      priority,
      tag,
      tagColor,
      status,
    });
    hubTasks.unshift(task);
    saveHubTasks();
    renderHubTasksUI();
    return task;
  }

  function setHubTaskStatus(taskId, nextStatus) {
    const idx = hubTasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return false;
    const valid = nextStatus === "todo" || nextStatus === "in_progress" || nextStatus === "done" ? nextStatus : "todo";
    hubTasks[idx].status = valid;
    hubTasks[idx].done = valid === "done";
    saveHubTasks();
    renderHubTasksUI();
    return true;
  }

  function toggleHubTaskDone(taskId) {
    const idx = hubTasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return false;
    const nextStatus = hubTasks[idx].status === "done" ? "in_progress" : "done";
    return setHubTaskStatus(taskId, nextStatus);
  }

  function syncHubTaskTagUI() {
    if (hubTaskTagLabel) hubTaskTagLabel.textContent = hubSelectedTaskTag || "Select tag";
    if (hubTaskTagDot) {
      hubTaskTagDot.style.setProperty(
        "--selected-tag-color",
        hubSelectedTaskTag ? getTaskTagColor(hubSelectedTaskTag, hubSelectedTaskTagColor) : "rgba(245, 244, 236, 0.42)"
      );
    }
    if (hubTaskTagClear) hubTaskTagClear.hidden = !hubSelectedTaskTag;
  }

  function setHubTaskTagPopoverOpen(open) {
    if (!hubTaskTagPopover) return;
    hubTaskTagPopover.hidden = !open;
    hubTaskTagBtn?.setAttribute("aria-expanded", String(Boolean(open)));
    if (open && hubTaskTagInput) {
      hubTaskTagInput.value = hubSelectedTaskTag;
    }
  }

  function ensureHubTaskMenuPortal() {
    if (hubTaskMenuPortalEl && document.body.contains(hubTaskMenuPortalEl)) {
      return hubTaskMenuPortalEl;
    }
    const el = document.createElement("div");
    el.id = "hub-task-menu-portal";
    el.className = "hub-task-menu-portal";
    el.setAttribute("role", "menu");
    el.hidden = true;
    document.body.appendChild(el);
    hubTaskMenuPortalEl = el;
    el.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-task-menu-action]");
      if (!btn || !hubOpenTaskMenuId) return;
      const id = hubOpenTaskMenuId;
      const action = btn.dataset.taskMenuAction;
      closeHubTaskMenuPortal();
      if (action === "edit") {
        hubEditingTaskId = id;
        renderHubTasksUI();
        hubTaskManageList?.querySelector("[data-hub-task-edit-input]")?.focus();
      } else if (action === "move-todo") {
        setHubTaskStatus(id, "todo");
      } else if (action === "move-progress") {
        setHubTaskStatus(id, "in_progress");
      } else if (action === "move-done") {
        setHubTaskStatus(id, "done");
      } else if (action === "delete") {
        const idx = hubTasks.findIndex((t) => t.id === id);
        if (idx !== -1) {
          hubTasks.splice(idx, 1);
          if (hubEditingTaskId === id) hubEditingTaskId = null;
          saveHubTasks();
          renderHubTasksUI();
        }
      }
    });
    return el;
  }

  function closeHubTaskMenuPortal() {
    hubOpenTaskMenuId = null;
    if (hubTaskMenuPortalEl) hubTaskMenuPortalEl.hidden = true;
  }

  function openHubTaskMenuPortal(taskId, triggerBtn) {
    const task = hubTasks.find((t) => t.id === taskId);
    if (!task || !triggerBtn) return;
    if (hubOpenTaskMenuId === taskId && hubTaskMenuPortalEl && !hubTaskMenuPortalEl.hidden) {
      closeHubTaskMenuPortal();
      return;
    }
    const el = ensureHubTaskMenuPortal();
    hubOpenTaskMenuId = taskId;
    const moves = [];
    if (task.status !== "todo") moves.push('<button type="button" data-task-menu-action="move-todo" role="menuitem">Move to To do</button>');
    if (task.status !== "in_progress") moves.push('<button type="button" data-task-menu-action="move-progress" role="menuitem">Move to In progress</button>');
    if (task.status !== "done") moves.push('<button type="button" data-task-menu-action="move-done" role="menuitem">Move to Done</button>');
    el.innerHTML = `
      <button type="button" data-task-menu-action="edit" role="menuitem">Edit</button>
      ${moves.join("")}
      <button type="button" class="is-danger" data-task-menu-action="delete" role="menuitem">Delete</button>
    `;
    el.hidden = false;
    const rect = triggerBtn.getBoundingClientRect();
    const menuW = el.offsetWidth || 160;
    const menuH = el.offsetHeight || 136;
    let left = Math.max(10, Math.min(window.innerWidth - menuW - 10, rect.right - menuW));
    let mTop = rect.bottom + 4;
    if (mTop + menuH > window.innerHeight - 10 && rect.top - menuH - 4 > 10) {
      mTop = rect.top - menuH - 4;
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(mTop)}px`;
  }

  function renderHubTasksUI() {
    const normalized = hubTasks.map((t) => {
      if (!t.status) return normalizeHubTask(t);
      return t;
    });
    hubTasks = normalized;
    const todoList = hubTasks.filter((t) => t.status === "todo");
    const inProgress = hubTasks.filter((t) => t.status === "in_progress");
    const doneList = hubTasks.filter((t) => t.status === "done");
    const total = hubTasks.length;
    const doneCount = doneList.length;

    if (hubCenterTasksCount) {
      hubCenterTasksCount.textContent = total > 0 ? `${doneCount}/${total}` : "0";
    }

    const todoSvg =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"></rect><line x1="8" y1="9.5" x2="16" y2="9.5"></line><line x1="8" y1="14.5" x2="13" y2="14.5"></line></svg>';
    const clockSvg =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline></svg>';
    const doneCircleSvg =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><polyline points="8.5 12.2 11 14.7 15.8 9.6"></polyline></svg>';
    const itemCheckSvg =
      '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    const dragDotsSvg =
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="3.5" r="1.2"></circle><circle cx="10.5" cy="3.5" r="1.2"></circle><circle cx="5.5" cy="8" r="1.2"></circle><circle cx="10.5" cy="8" r="1.2"></circle><circle cx="5.5" cy="12.5" r="1.2"></circle><circle cx="10.5" cy="12.5" r="1.2"></circle></svg>';
    const moreDotsSvg =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="6" cy="12" r="1.7"></circle><circle cx="12" cy="12" r="1.7"></circle><circle cx="18" cy="12" r="1.7"></circle></svg>';
    const prioritySvg = (prio) => {
      const color = prio === "high" ? "#f87171" : prio === "low" ? "#60a5fa" : "#fbbf24";
      const label = prio === "high" ? "High priority" : prio === "low" ? "Low priority" : "Medium priority";
      return `<span class="hub-center-task-priority-icon" title="${label}" aria-label="${label}"><svg viewBox="0 0 24 24" width="12" height="12" fill="${color}" aria-hidden="true"><path d="M5 3v18"></path><path d="M5 4h11l-2.5 4L16 12H5z"></path><line x1="5" y1="3" x2="5" y2="21" stroke="${color}" stroke-width="2.2" stroke-linecap="round"></line></svg></span>`;
    };

    // Sync center Today's Tasks display
    const renderCenterItems = (items) =>
      items
        .map((task) => {
          const prio = task.priority === "high" ? "high" : task.priority === "low" ? "low" : "medium";
          const tagHtml = task.tag
            ? `<span class="hub-center-task-tag-white">${escapeHtml(task.tag)}</span>`
            : "";
          return `
            <li class="hub-center-task-item${task.done ? " is-done" : ""}" data-hub-center-task-id="${escapeHtml(task.id)}">
              <button type="button" class="hub-center-task-indicator" data-hub-center-toggle="${escapeHtml(task.id)}" aria-label="${task.done ? "Mark task in progress" : "Mark task done"}" aria-pressed="${task.done}">${task.done ? itemCheckSvg : ""}</button>
              <span class="hub-center-task-text" title="${escapeHtml(task.text)}">${escapeHtml(task.text)}</span>
              <span class="hub-center-task-badges">
                ${tagHtml}
                ${prioritySvg(prio)}
              </span>
            </li>
          `;
        })
        .join("");

    if (hubCenterTasksList) {
      const parts = [];
      if (todoList.length > 0) {
        parts.push(`
          <section class="hub-tasks-group" aria-label="To do">
            <div class="hub-tasks-group-head">${todoSvg}<span>To do</span></div>
            <ul class="hub-center-tasks-list" role="list">${renderCenterItems(todoList)}</ul>
          </section>
        `);
      }
      if (inProgress.length > 0) {
        parts.push(`
          <section class="hub-tasks-group" aria-label="In progress">
            <div class="hub-tasks-group-head is-progress">${clockSvg}<span>In progress</span></div>
            <ul class="hub-center-tasks-list" role="list">${renderCenterItems(inProgress)}</ul>
          </section>
        `);
      }
      if (doneList.length > 0) {
        parts.push(`
          <section class="hub-tasks-group" aria-label="Done">
            <div class="hub-tasks-group-head is-done">${doneCircleSvg}<span>Done</span></div>
            <ul class="hub-center-tasks-list" role="list">${renderCenterItems(doneList)}</ul>
          </section>
        `);
      }
      hubCenterTasksList.innerHTML = parts.join("");
    }
    if (hubCenterTasksEmpty) hubCenterTasksEmpty.hidden = total > 0;

    // Render 3-stage interactive Tasks drawer
    const renderManageItems = (items) =>
      items
        .map((task) => {
          if (hubEditingTaskId === task.id) {
            return `
              <li class="hub-task-manage-item" data-hub-task-id="${escapeHtml(task.id)}" data-task-status="${task.status}">
                <div class="hub-task-edit-row">
                  <input type="text" class="hub-input" data-hub-task-edit-input maxlength="120" value="${escapeHtml(task.text)}" />
                  <button type="button" class="hub-pill-mini-btn" data-hub-task-action="save-edit">Save</button>
                  <button type="button" class="hub-pill-mini-btn is-subtle" data-hub-task-action="cancel-edit">&times;</button>
                </div>
              </li>
            `;
          }
          const tagHtml = task.tag
            ? `<span class="hub-task-tag-pill"><i style="--tag-dot:${escapeHtml(getTaskTagColor(task.tag, task.tagColor))}"></i>${escapeHtml(task.tag)}</span>`
            : "";
          return `
            <li class="hub-task-manage-item${task.done ? " is-done" : ""}" draggable="true" data-hub-task-id="${escapeHtml(task.id)}" data-task-status="${task.status}">
              <div class="hub-task-manage-row">
                <button type="button" class="hub-task-drag-handle" aria-label="Drag to reorder or move" title="Drag task">${dragDotsSvg}</button>
                <div class="hub-task-title-col">
                  <span class="hub-task-manage-text" title="${escapeHtml(task.text)}">${escapeHtml(task.text)}</span>
                  ${tagHtml}
                </div>
                <button type="button" class="hub-task-more-btn" data-hub-task-action="menu" aria-label="Task actions" title="Task actions">${moreDotsSvg}</button>
                <button type="button" class="hub-task-toggle-btn" data-hub-task-action="toggle" aria-label="${task.done ? "Move back to In progress" : "Mark task done"}" aria-pressed="${task.done}">${task.done ? itemCheckSvg : ""}</button>
              </div>
            </li>
          `;
        })
        .join("");

    if (hubTaskManageList) {
      const stages = [
        { key: "todo", label: "To do", headCls: "is-todo", icon: todoSvg, items: todoList, empty: "Nothing planned yet" },
        { key: "in_progress", label: "In progress", headCls: "is-progress", icon: clockSvg, items: inProgress, empty: "Nothing in progress" },
        { key: "done", label: "Done", headCls: "is-done", icon: doneCircleSvg, items: doneList, empty: "Finished tasks land here" },
      ];
      hubTaskManageList.innerHTML = stages
        .map(
          (st) => `
          <section class="hub-task-stage-group" data-task-drop-status="${st.key}" aria-label="${st.label}">
            <div class="hub-task-stage-head ${st.headCls}">
              ${st.icon}
              <span>${st.label}</span>
              <span class="hub-task-stage-count">${st.items.length}</span>
            </div>
            ${
              st.items.length > 0
                ? `<ul class="hub-task-manage-list" role="list">${renderManageItems(st.items)}</ul>`
                : `<p class="hub-task-stage-empty">${st.empty}</p>`
            }
          </section>
        `
        )
        .join("");
    }
  }

  // --- Call Drawer Participant Grid & Screen Share (Reuses WebRTC state) ---
  function stopHubScreenShareTracksOnly() {
    if (hubScreenStream) {
      hubScreenStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      hubScreenStream = null;
    }
    hubPreShareCamTrack = null;
    hubIsScreenSharing = false;
  }

  async function toggleHubScreenShare() {
    if (!activeRoomCode || !currentUser) return;
    if (hubIsScreenSharing) {
      const camTrack = hubPreShareCamTrack;
      if (hubScreenStream) {
        hubScreenStream.getTracks().forEach((t) => {
          try { t.stop(); } catch (_) {}
          if (localStream) {
            try { localStream.removeTrack(t); } catch (_) {}
          }
        });
      }
      hubScreenStream = null;
      hubIsScreenSharing = false;
      hubPreShareCamTrack = null;
      if (camTrack && camTrack.readyState === "live" && localStream) {
        localStream.addTrack(camTrack);
        isVideoOn = true;
      } else {
        isVideoOn = false;
      }
      syncAllRoomPeerOffers();
      updateCallUI();
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      showGlobalToast("Screen sharing is not supported in this browser.", 3000);
      return;
    }
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = screen.getVideoTracks()[0];
      if (!screenTrack || !activeRoomCode) {
        screen.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
        return;
      }
      const wasLocalActive = hasLocalCallActive();
      if (!localStream) localStream = new MediaStream();
      const existingVid = localStream.getVideoTracks()[0] || null;
      hubPreShareCamTrack = existingVid && existingVid.readyState === "live" ? existingVid : null;
      if (existingVid) {
        try { localStream.removeTrack(existingVid); } catch (_) {}
      }
      localStream.addTrack(screenTrack);
      hubScreenStream = screen;
      hubIsScreenSharing = true;
      isVideoOn = true;
      screenTrack.onended = () => {
        if (hubIsScreenSharing) toggleHubScreenShare();
      };
      if (!wasLocalActive) {
        hideRoomCallRingBanner();
        socket.emit("webrtc-call-start", {
          roomCode: activeRoomCode,
          from: currentUser.userId,
          fromSocketId: socket.id,
          callType: "video",
        });
      }
      syncAllRoomPeerOffers();
      updateCallUI();
    } catch (_) {}
  }

  function syncHubCallDrawerUI() {
    if (!hubCallStage) return;
    hubCallMicBtn?.classList.toggle("is-muted", !isMicOn);
    hubCallMicBtn?.classList.toggle("is-active", isMicOn);
    hubCallMicBtn?.setAttribute("aria-pressed", String(isMicOn));
    hubCallMicBtn?.setAttribute("aria-label", isMicOn ? "Mute Microphone" : "Turn On Microphone");
    hubCallMicBtn?.setAttribute("title", isMicOn ? "Mute Microphone" : "Turn On Microphone");

    hubCallCamBtn?.classList.toggle("is-active", isVideoOn && !hubIsScreenSharing);
    hubCallCamBtn?.setAttribute("aria-pressed", String(isVideoOn && !hubIsScreenSharing));
    hubCallCamBtn?.setAttribute("aria-label", isVideoOn ? "Turn Off Camera" : "Turn On Camera");
    hubCallCamBtn?.setAttribute("title", isVideoOn ? "Turn Off Camera" : "Turn On Camera");

    hubCallScreenBtn?.classList.toggle("is-active", hubIsScreenSharing);
    hubCallScreenBtn?.setAttribute("aria-pressed", String(hubIsScreenSharing));
    hubCallScreenBtn?.setAttribute("title", hubIsScreenSharing ? "Stop Sharing" : "Share Screen");

    hubDockCallBtn?.classList.toggle("is-active", hubActiveLeftDrawer === "call" || hasLocalCallActive());

    const activeCount = (hasLocalCallActive() ? 1 : 0) + roomActiveCallers.size;
    if (hubCallStatus) {
      hubCallStatus.textContent =
        activeCount > 0 ? `${activeCount} in voice/video` : "Ready to connect";
    }

    const participants = Array.isArray(currentRoomState?.participants)
      ? currentRoomState.participants
      : currentUser
      ? [currentUser]
      : [];

    const micOnSvg = '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z"/></svg>';
    const micOffSvg = '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M19 11h-1.7c0 .74-.16 1.43-.43 2.05l1.23 1.23c.56-.98.9-2.09.9-3.28zm-4.02.17c0-.06.02-.11.02-.17V5c0-1.66-1.34-3-3-3S9 3.34 9 5v.18l5.98 5.99zM4.27 3L3 4.27l6.01 6.01V11c0 1.66 1.33 3 2.99 3 .22 0 .44-.03.65-.08l1.66 1.66c-.71.33-1.5.52-2.31.52-2.76 0-5.3-2.1-5.3-5.1H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c.91-.13 1.77-.45 2.54-.9L19.73 21 21 19.73 4.27 3z"/></svg>';

    hubCallStage.querySelectorAll("video, audio").forEach((el) => {
      try { el.pause?.(); } catch (_) {}
      el.srcObject = null;
    });
    hubCallStage.innerHTML = "";
    const countKey = participants.length >= 5 ? "many" : String(Math.max(1, participants.length));
    hubCallStage.dataset.count = countKey;
    participants.forEach((p) => {
      const uid = p?.userId || "";
      const isSelf = Boolean(currentUser?.userId && uid === currentUser.userId);
      const peerEntry = !isSelf ? roomPeerConnections.get(uid) : null;
      const stream = isSelf ? localStream : peerEntry?.stream || null;
      const hasVideo = Boolean(
        isSelf
          ? isVideoOn && hasLiveLocalVideoTrack(localStream)
          : stream && stream.getVideoTracks().some((t) => t.readyState === "live" && t.enabled)
      );
      const muted = isSelf
        ? !isMicOn
        : roomParticipantMicState.has(uid)
        ? Boolean(roomParticipantMicState.get(uid))
        : true;
      const inCall = isSelf ? hasLocalCallActive() : Boolean(roomActiveCallers.has(uid) || hasVideo);

      const tile = document.createElement("div");
      tile.className = `hub-call-tile${hasVideo ? " has-video" : ""}${inCall ? " is-in-call" : ""}${isSelf ? " is-self" : ""}`;

      const avatar = document.createElement("img");
      avatar.className = "hub-call-tile-avatar";
      avatar.src = resolveAssetSrc(p?.profilePic, "img/dev.jpg");
      avatar.alt = p?.fullName || "Member";

      const vid = document.createElement("video");
      const isLocalWebcam = Boolean(isSelf && !hubIsScreenSharing);
      const isLocalScreen = Boolean(isSelf && hubIsScreenSharing);
      vid.className = `hub-call-tile-video${isLocalWebcam ? " is-local-webcam" : ""}${isLocalScreen ? " is-screen-share" : ""}`;
      vid.autoplay = true;
      vid.playsInline = true;
      vid.muted = isSelf;
      if (hasVideo && stream) {
        vid.srcObject = stream;
        vid.play?.().catch(() => {});
        bindVideoAspectRatio(vid, tile, isLocalScreen ? "16 / 9" : "4 / 3");
      }

      const namePill = document.createElement("div");
      namePill.className = "hub-call-name-pill";
      const micDot = document.createElement("span");
      micDot.className = `hub-call-mic-dot${muted ? " is-muted" : ""}`;
      micDot.innerHTML = muted ? micOffSvg : micOnSvg;
      const label = document.createElement("span");
      label.textContent = isSelf ? `${p?.fullName || "You"} (You)` : p?.fullName || "Jammer";
      namePill.appendChild(micDot);
      namePill.appendChild(label);

      tile.appendChild(avatar);
      tile.appendChild(vid);
      tile.appendChild(namePill);
      hubCallStage.appendChild(tile);
    });
  }

  function syncRoomHubFromRoomState(room) {
    if (!room) return;
    const resolvedRoomName = String(room.roomName || "").trim() || "Room";
    if (displayRoomName) {
      displayRoomName.textContent = resolvedRoomName;
    }
    if (hubCenterRoomName) {
      hubCenterRoomName.textContent = String(room.roomName || "").trim() || "Room Hub";
    }
    if (hubCenterRoomDesc) {
      const desc = String(room.roomDescription || "").trim();
      hubCenterRoomDesc.textContent = desc;
      hubCenterRoomDesc.hidden = !desc;
    }
    populateHubSettingsForm();
    updateHubNowPlayingPill();
    if (Array.isArray(room.events)) {
      window.__jammingStudyEvents?.syncFromRoom?.(room.roomCode, room.events);
    }
    if (hubActiveLeftDrawer === "call") {
      syncHubCallDrawerUI();
    }
  }

  function enterRoomHubMode(room) {
    const compact = isCompactHubViewport();
    const isDesktop = window.innerWidth > 925 && !compact;
    const snap =
      restoredRoomSnapshot && restoredRoomSnapshot.roomCode === room?.roomCode
        ? restoredRoomSnapshot
        : null;
    restoredRoomSnapshot = null;

    setHubSoundPopoverOpen(false);
    hideReportsWeekTooltip();
    closeHubTaskMenuPortal();
    hubReportsServerData = null;
    hubReportsSelectedUserId = currentUser?.userId || "";
    hubReportsSelectedDate = getLocalStudyDateKey();
    const nowDt = new Date();
    hubReportsViewMonth = { year: nowDt.getFullYear(), month: nowDt.getMonth() };
    hubReportsViewYear = nowDt.getFullYear();
    hubReportsMode =
      snap?.hubOpenPanels?.reportsMode &&
      ["day", "week", "month"].includes(snap.hubOpenPanels.reportsMode)
        ? snap.hubOpenPanels.reportsMode
        : "day";
    hubChatUnreadCount = 0;
    hubCenterTasksDismissed = Boolean(snap?.hubOpenPanels?.centerTasksHidden);
    hubLastFocusedPanel = null;
    lastRestoredWatchQueueOpen = Boolean(snap?.roomMode === "watch" && snap?.watchQueueOpen);
    updateHubChatBadge();
    startHubClock();
    applyHubVolumeState();
    loadHubTasks();
    renderHubAudioList();

    if (isCompactMovieOnlyViewport() || snap?.roomMode === "watch") {
      section2?.classList.remove("hub-mode");
      setHubStudyOpen(false, { skipCloseOthers: true, skipPersist: true });
      setHubLeftDrawer(null, false, { skipCloseOthers: true, skipPersist: true });
      setHubChatOpen(false, { skipCloseOthers: true, skipPersist: true });
      syncRoomHubFromRoomState(room);
      updateHubNowPlayingPill();
      return;
    }

    section2?.classList.add("hub-mode");
    syncRoomHubFromRoomState(room);
    try {
      window.postMessage({ type: "JAMMING_REQUEST_NOW_PLAYING" }, window.location.origin);
    } catch (_) {}
    updateHubNowPlayingPill();

    if (snap?.hubOpenPanels) {
      const p = snap.hubOpenPanels;
      if (compact) {
        setHubStudyOpen(false, { skipCloseOthers: true, skipPersist: true });
        setHubLeftDrawer(null, false, { skipCloseOthers: true, skipPersist: true });
        setHubChatOpen(false, { skipCloseOthers: true, skipPersist: true });
        const focusPanel = p.lastFocusedPanel || null;
        if (focusPanel === "study") {
          setHubStudyOpen(true, { skipAutoOpen: true, skipPersist: true });
        } else if (focusPanel === "chat") {
          setHubChatOpen(true, { skipPersist: true });
        } else if (
          focusPanel &&
          ["reports", "tasks", "audio", "call", "settings"].includes(focusPanel)
        ) {
          setHubLeftDrawer(focusPanel, true, { skipPersist: true });
        }
      } else {
        setHubLeftDrawer(p.leftDrawer || null, Boolean(p.leftDrawer), {
          skipCloseOthers: true,
          skipPersist: true,
        });
        setHubChatOpen(Boolean(p.chatOpen), { skipCloseOthers: true, skipPersist: true });
        setHubStudyOpen(Boolean(p.studyOpen), {
          skipAutoOpen: true,
          skipCloseOthers: true,
          skipPersist: true,
        });
      }
      window.dispatchEvent(
        new CustomEvent("jamming:hub-study-restore", {
          detail: {
            roomCode: room?.roomCode,
            studyTab: p.studyTab,
            studyView: p.studyView,
            studySubjectId: p.studySubjectId,
          },
        })
      );
      updateHubCenterTasksVisibility();
      return;
    }

    setHubStudyOpen(false, { skipCloseOthers: true, skipPersist: true });
    if (isDesktop) {
      setHubLeftDrawer("tasks", true, { skipCloseOthers: true, skipPersist: true });
      setHubChatOpen(true, { skipCloseOthers: true, skipPersist: true });
    } else {
      setHubLeftDrawer(null, false, { skipCloseOthers: true, skipPersist: true });
      setHubChatOpen(false, { skipCloseOthers: true, skipPersist: true });
    }
    updateHubCenterTasksVisibility();
  }

  function resetRoomHubState() {
    stopHubClock();
    diPausedAmbientIds = [];
    diRoomPausedViaIsland = false;
    stopDiTickTimer();
    clearDiHoverTimers();
    clearTimeout(diHideTimer);
    diHideTimer = null;
    clearTimeout(hubReportsRefreshTimer);
    hubReportsRefreshTimer = null;
    hubReportsServerData = null;
    hubReportsSelectedUserId = "";
    hideReportsWeekTooltip();
    closeHubTaskMenuPortal();
    stopAllHubAmbientSounds();
    stopHubScreenShareTracksOnly();
    setHubLeftDrawer(null, false, { skipCloseOthers: true, skipPersist: true });
    setHubChatOpen(false, { skipCloseOthers: true, skipPersist: true });
    setHubStudyOpen(false, { skipCloseOthers: true, skipPersist: true });
    setHubSoundPopoverOpen(false);
    setDynamicIslandExpanded(false);
    hubChatUnreadCount = 0;
    hubCenterTasksDismissed = false;
    hubLastFocusedPanel = null;
    updateHubChatBadge();
    applyHubBackground("");
    section2?.classList.remove("hub-mode", "hub-chat-open");
    if (hubNowPlayingPill) {
      hubNowPlayingPill.classList.remove("is-visible", "is-expanded");
      hubNowPlayingPill.hidden = true;
    }
    hubTasks = [];
    hubEditingTaskId = null;
    renderHubTasksUI();
  }

  // Dock & Drawer Listeners
  hubDockTasksBtn?.addEventListener("click", () => {
    setHubSoundPopoverOpen(false);
    setHubLeftDrawer("tasks");
  });
  hubDockAudioBtn?.addEventListener("click", () => {
    setHubSoundPopoverOpen(false);
    setHubLeftDrawer("audio");
  });
  hubDockCallBtn?.addEventListener("click", () => {
    setHubSoundPopoverOpen(false);
    setHubLeftDrawer("call");
  });
  hubDockSettingsBtn?.addEventListener("click", () => {
    setHubSoundPopoverOpen(false);
    setHubLeftDrawer("settings");
  });
  hubDockChatBtn?.addEventListener("click", () => {
    setHubSoundPopoverOpen(false);
    setHubChatOpen(!hubIsChatOpen);
  });
  hubDockStudyBtn?.addEventListener("click", () => {
    setHubSoundPopoverOpen(false);
    setHubStudyOpen(!hubIsStudyOpen, { preserveSession: isCompactHubViewport() });
  });
  hubDockWatchBtn?.addEventListener("click", () => {
    setHubLeftDrawer(null, false, { skipCloseOthers: true, skipPersist: true });
    setHubChatOpen(false, { skipCloseOthers: true, skipPersist: true });
    setHubSoundPopoverOpen(false);
    section2?.classList.remove("hub-mode");
    updateHubNowPlayingPill();
    syncChatTopOffset();
    saveViewState({ roomMode: "watch" });
  });
  hubReturnBtn?.addEventListener("click", () => {
    if (!activeRoomCode || isCompactMovieOnlyViewport()) return;
    section2?.classList.add("hub-mode");
    updateHubNowPlayingPill();
    if (hubActiveLeftDrawer === "call") syncHubCallDrawerUI();
    saveViewState({ roomMode: "hub" });
  });

  // Exit Room Hub cleanly into Movie section if viewport shrinks below 425px
  const handleCompactMovieOnlyViewportChange = () => {
    if (!isCompactMovieOnlyViewport() || !isHubModeActive()) return;
    setHubStudyOpen(false, { preserveSession: true, skipCloseOthers: true, skipPersist: true });
    setHubLeftDrawer(null, false, { skipCloseOthers: true, skipPersist: true });
    setHubChatOpen(false, { skipCloseOthers: true, skipPersist: true });
    setHubSoundPopoverOpen(false);
    setDynamicIslandExpanded(false);
    section2?.classList.remove("hub-mode");
    updateHubNowPlayingPill();
    syncChatTopOffset();
  };
  if (compactMovieOnlyMql?.addEventListener) {
    compactMovieOnlyMql.addEventListener("change", handleCompactMovieOnlyViewportChange);
  } else {
    window.addEventListener("resize", handleCompactMovieOnlyViewportChange);
  }

  // Collapse extra open panels when resizing from >1024px down to <=1024px
  const handleCompactHubViewportChange = () => {
    const nowCompact = isCompactHubViewport();
    const enteredCompact = nowCompact && !wasCompactHubViewport;
    wasCompactHubViewport = nowCompact;
    if (!isHubModeActive()) return;
    if (enteredCompact) {
      const openList = [];
      if (hubIsStudyOpen) openList.push("study");
      if (hubIsChatOpen) openList.push("chat");
      if (hubActiveLeftDrawer) openList.push(hubActiveLeftDrawer);
      if (openList.length > 1) {
        const keep =
          hubLastFocusedPanel && openList.includes(hubLastFocusedPanel)
            ? hubLastFocusedPanel
            : openList[0];
        if (keep !== "study" && hubIsStudyOpen) {
          setHubStudyOpen(false, { preserveSession: true, skipCloseOthers: true, skipPersist: true });
        }
        if (keep !== "chat" && hubIsChatOpen) {
          setHubChatOpen(false, { skipCloseOthers: true, skipPersist: true });
        }
        if (keep !== hubActiveLeftDrawer && hubActiveLeftDrawer) {
          setHubLeftDrawer(null, false, { skipCloseOthers: true, skipPersist: true });
        }
        hubLastFocusedPanel = keep;
      }
      updateHubCenterTasksVisibility();
      saveViewState();
    } else if (!nowCompact) {
      updateHubCenterTasksVisibility();
    }
  };
  if (compactHubMql?.addEventListener) {
    compactHubMql.addEventListener("change", handleCompactHubViewportChange);
  } else {
    window.addEventListener("resize", handleCompactHubViewportChange);
  }
  // Dynamic Island Interactions (single-shell spring morph, zero jitter, scrubber-safe)
  hubNowPlayingPill?.addEventListener("click", (e) => {
    e.stopPropagation();
  });
  hubDiCollapsed?.addEventListener("click", (e) => {
    e.stopPropagation();
    setHubSoundPopoverOpen(false);
    if (diIsExpanded) {
      diSuppressHoverUntilLeave = true;
      setDynamicIslandExpanded(false);
    } else {
      setDynamicIslandExpanded(true, { pinned: true });
    }
  });
  document.getElementById("hub-di-expand-meta")?.addEventListener("click", (e) => {
    if (!diIsExpanded) return;
    e.stopPropagation();
    setHubSoundPopoverOpen(false);
    diSuppressHoverUntilLeave = true;
    setDynamicIslandExpanded(false);
  });
  hubNowPlayingPill?.addEventListener("mouseenter", () => {
    clearTimeout(diHoverCloseTimer);
    diHoverCloseTimer = null;
    if (!diHoverCapable.matches || diSuppressHoverUntilLeave || diIsExpanded) return;
    if (!isHubModeActive() || getDiSources().length === 0) return;
    clearTimeout(diHoverOpenTimer);
    diHoverOpenTimer = setTimeout(() => {
      diHoverOpenTimer = null;
      if (!diIsExpanded && !diSuppressHoverUntilLeave) {
        setDynamicIslandExpanded(true, { pinned: false });
      }
    }, DI_HOVER_OPEN_DELAY_MS);
  });
  hubNowPlayingPill?.addEventListener("mouseleave", () => {
    diSuppressHoverUntilLeave = false;
    clearTimeout(diHoverOpenTimer);
    diHoverOpenTimer = null;
    if (!diHoverCapable.matches || !diIsExpanded || diPinnedOpen || diIsScrubbing) return;
    clearTimeout(diHoverCloseTimer);
    diHoverCloseTimer = setTimeout(() => {
      diHoverCloseTimer = null;
      if (diIsExpanded && !diPinnedOpen && !diIsScrubbing) {
        setDynamicIslandExpanded(false);
      }
    }, DI_HOVER_CLOSE_DELAY_MS);
  });
  hubDiPrevBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    handleDiSkip(-1);
  });
  hubDiPlayBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleDiPlayback();
  });
  hubDiNextBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    handleDiSkip(1);
  });
  hubDiSourceDots?.addEventListener("click", (e) => {
    e.stopPropagation();
    const sources = getDiSources();
    if (sources.length <= 1) return;
    const dot = e.target.closest("[data-di-source-id]");
    if (dot?.dataset?.diSourceId) {
      diActiveSourceId = dot.dataset.diSourceId;
      diManualSourceId = diActiveSourceId;
    } else {
      const idx = sources.findIndex((s) => s.sourceId === diActiveSourceId);
      const next = sources[(idx + 1) % sources.length];
      diActiveSourceId = next?.sourceId || sources[0].sourceId;
      diManualSourceId = diActiveSourceId;
    }
    updateHubNowPlayingPill();
  });
  hubDiSeek?.addEventListener("click", (e) => {
    e.stopPropagation();
  });
  hubDiSeek?.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    diIsScrubbing = true;
    clearTimeout(diHoverCloseTimer);
    diHoverCloseTimer = null;
  });
  const endDiScrub = () => {
    diIsScrubbing = false;
  };
  hubDiSeek?.addEventListener("pointerup", endDiScrub);
  hubDiSeek?.addEventListener("pointercancel", endDiScrub);
  window.addEventListener("pointerup", () => {
    if (diIsScrubbing) diIsScrubbing = false;
  });
  window.addEventListener("pointercancel", () => {
    if (diIsScrubbing) diIsScrubbing = false;
  });
  hubDiSeek?.addEventListener("input", () => {
    const active = getDiActiveSource();
    const dur = Number(active?.duration) || Number(hubDiSeek.max) || 0;
    if (!dur) return;
    const target = clampNumber(Number(hubDiSeek.value) || 0, 0, dur);
    const pct = (target / dur) * 100;
    hubNowPlayingPill?.style.setProperty("--di-progress", `${pct.toFixed(3)}%`);
    if (hubDiTimeElapsed) hubDiTimeElapsed.textContent = formatDiTime(target);
    if (hubDiTimeRemaining) hubDiTimeRemaining.textContent = `-${formatDiTime(Math.max(0, dur - target))}`;
  });
  hubDiSeek?.addEventListener("change", () => {
    diIsScrubbing = false;
    const active = getDiActiveSource();
    if (!active || !(active.duration > 0)) return;
    const target = clampNumber(Number(hubDiSeek.value) || 0, 0, active.duration);
    if (active.kind === "room") {
      if (activeRoomCode && !canControlPlayback()) {
        notifyControlDenied();
        renderDiProgress(active);
        return;
      }
      if (timelineSlider && Number(timelineSlider.max) > 0) {
        timelineSlider.value = String(target);
        timelineSlider.dispatchEvent(new Event("change", { bubbles: true }));
      }
      dispatchDiMediaControl("seek", target, active);
      return;
    }
    const nowMs = Date.now();
    const anchor = diExternalAnchors.get(active.sourceId);
    if (anchor) {
      anchor.baseTime = target;
      anchor.anchorAtMs = nowMs;
      anchor.duration = active.duration;
    }
    active.position = target;
    diLastTickAt = nowMs;
    diLastSeekVal = NaN;
    renderDiProgress(active);
    dispatchDiMediaControl("seek", target, active);
  });
  hubDiMiniCover?.addEventListener("error", () => {
    hubDiMiniCover.hidden = true;
    if (hubDiMiniFallback) hubDiMiniFallback.hidden = false;
  });
  hubDiSourceBadgeImg?.addEventListener("error", () => {
    hubDiSourceBadgeImg.hidden = true;
    if (hubDiSourceBadgeSvg) hubDiSourceBadgeSvg.hidden = false;
  });
  window.addEventListener("resize", () => {
    if (!diIsExpanded || !isHubModeActive()) return;
    requestAnimationFrame(() => {
      syncDiMarquee();
    });
  });

  // Reports Drawer & Calendar Events
  hubReportsTabs?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-report-mode]");
    if (!btn) return;
    setHubReportsMode(btn.dataset.reportMode || "day");
  });
  hubReportsPrevBtn?.addEventListener("click", () => stepHubReportsPeriod(-1));
  hubReportsNextBtn?.addEventListener("click", () => stepHubReportsPeriod(1));
  hubReportsWeekPrevBtn?.addEventListener("click", () => stepHubReportsMonth(-1));
  hubReportsWeekNextBtn?.addEventListener("click", () => stepHubReportsMonth(1));
  hubReportsMonthPrevBtn?.addEventListener("click", () => stepHubReportsYear(-1));
  hubReportsMonthNextBtn?.addEventListener("click", () => stepHubReportsYear(1));
  hubReportsCalGrid?.addEventListener("click", (e) => {
    const cell = e.target.closest("[data-report-date]");
    if (!cell?.dataset?.reportDate) return;
    const picked = cell.dataset.reportDate;
    const dt = parseStudyDateKey(picked);
    hubReportsSelectedDate = picked;
    hubReportsViewMonth = { year: dt.getFullYear(), month: dt.getMonth() };
    renderHubReportsUI();
    fetchHubStudyReports();
  });
  hubReportsMembers?.addEventListener("click", (e) => {
    const row = e.target.closest("[data-report-member-id]");
    if (!row?.dataset?.reportMemberId) return;
    hubReportsSelectedUserId = row.dataset.reportMemberId;
    hideReportsWeekTooltip();
    renderHubReportsUI();
  });
  if (hubReportsWeekBars) {
    hubReportsWeekBars.addEventListener("pointerover", (e) => {
      if (e.pointerType === "touch") return;
      const bar = e.target.closest("[data-week-idx]");
      if (!bar) return;
      const bucket = hubReportsWeekBuckets[Number(bar.dataset.weekIdx)];
      if (bucket) showReportsWeekTooltip(bar, bucket, { pinned: false });
    });
    hubReportsWeekBars.addEventListener("pointerout", (e) => {
      if (e.pointerType === "touch" || hubReportsWeekTipPinned) return;
      const bar = e.target.closest("[data-week-idx]");
      if (!bar) return;
      if (e.relatedTarget && bar.contains(e.relatedTarget)) return;
      hideReportsWeekTooltip();
    });
    hubReportsWeekBars.addEventListener("focusin", (e) => {
      const bar = e.target.closest("[data-week-idx]");
      if (!bar) return;
      const bucket = hubReportsWeekBuckets[Number(bar.dataset.weekIdx)];
      if (bucket) showReportsWeekTooltip(bar, bucket, { pinned: false });
    });
    hubReportsWeekBars.addEventListener("focusout", () => {
      if (!hubReportsWeekTipPinned) hideReportsWeekTooltip();
    });
    hubReportsWeekBars.addEventListener("click", (e) => {
      const bar = e.target.closest("[data-week-idx]");
      if (!bar) return;
      e.stopPropagation();
      const bucket = hubReportsWeekBuckets[Number(bar.dataset.weekIdx)];
      if (!bucket) return;
      if (hubReportsWeekTipPinned && hubReportsWeekTipAnchor === bar) {
        hideReportsWeekTooltip();
      } else {
        showReportsWeekTooltip(bar, bucket, { pinned: true });
      }
    });
  }
  if (hubReportsMonthBars) {
    hubReportsMonthBars.addEventListener("pointerover", (e) => {
      if (e.pointerType === "touch") return;
      const bar = e.target.closest("[data-month-idx]");
      if (!bar) return;
      const bucket = hubReportsMonthBuckets[Number(bar.dataset.monthIdx)];
      if (bucket) showReportsMonthTooltip(bar, bucket, { pinned: false });
    });
    hubReportsMonthBars.addEventListener("pointerout", (e) => {
      if (e.pointerType === "touch" || hubReportsWeekTipPinned) return;
      const bar = e.target.closest("[data-month-idx]");
      if (!bar) return;
      if (e.relatedTarget && bar.contains(e.relatedTarget)) return;
      hideReportsWeekTooltip();
    });
    hubReportsMonthBars.addEventListener("focusin", (e) => {
      const bar = e.target.closest("[data-month-idx]");
      if (!bar) return;
      const bucket = hubReportsMonthBuckets[Number(bar.dataset.monthIdx)];
      if (bucket) showReportsMonthTooltip(bar, bucket, { pinned: false });
    });
    hubReportsMonthBars.addEventListener("focusout", () => {
      if (!hubReportsWeekTipPinned) hideReportsWeekTooltip();
    });
    hubReportsMonthBars.addEventListener("click", (e) => {
      const bar = e.target.closest("[data-month-idx]");
      if (!bar) return;
      e.stopPropagation();
      const bucket = hubReportsMonthBuckets[Number(bar.dataset.monthIdx)];
      if (!bucket) return;
      if (hubReportsWeekTipPinned && hubReportsWeekTipAnchor === bar) {
        hideReportsWeekTooltip();
      } else {
        showReportsMonthTooltip(bar, bucket, { pinned: true });
      }
    });
  }
  hubDrawerReports?.querySelector(".hub-reports-body")?.addEventListener(
    "scroll",
    () => {
      if (hubReportsWeekTipAnchor) hideReportsWeekTooltip();
    },
    { passive: true }
  );
  socket.on("study-reports-updated", (payload = {}) => {
    if (!activeRoomCode || (payload.roomCode && payload.roomCode !== activeRoomCode)) return;
    scheduleHubReportsRefresh(500);
  });
  hubDockFullscreenBtn?.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch (_) {}
  });
  document.addEventListener("fullscreenchange", () => {
    const isFs = Boolean(document.fullscreenElement);
    hubDockFullscreenBtn?.classList.toggle("is-active", isFs);
    hubDockFullscreenBtn?.setAttribute("aria-pressed", String(isFs));
  });

  // Sound Popover
  hubDockSoundBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setHubSoundPopoverOpen(Boolean(hubSoundPopover && !hubSoundPopover.hidden ? false : true));
  });
  hubSoundSlider?.addEventListener("input", () => {
    const val = Math.max(0, Math.min(100, Number(hubSoundSlider.value) || 0));
    hubMasterVolume = val / 100;
    if (val > 0 && hubIsMuted) hubIsMuted = false;
    applyHubVolumeState();
  });
  hubSoundMuteBtn?.addEventListener("click", () => {
    hubIsMuted = !hubIsMuted;
    applyHubVolumeState();
  });
  document.addEventListener("click", (e) => {
    if (
      diIsExpanded &&
      hubNowPlayingPill &&
      !hubNowPlayingPill.contains(e.target)
    ) {
      setDynamicIslandExpanded(false);
    }
    if (
      hubSoundPopover &&
      !hubSoundPopover.hidden &&
      !hubSoundPopover.contains(e.target) &&
      !hubDockSoundBtn?.contains(e.target)
    ) {
      setHubSoundPopoverOpen(false);
    }
    if (
      hubOpenTaskMenuId &&
      !e.target.closest("#hub-task-menu-portal") &&
      !e.target.closest('[data-hub-task-action="menu"]')
    ) {
      closeHubTaskMenuPortal();
    }
    if (
      hubTaskTagPopover &&
      !hubTaskTagPopover.hidden &&
      !hubTaskTagPopover.contains(e.target) &&
      !hubTaskTagBtn?.contains(e.target)
    ) {
      setHubTaskTagPopoverOpen(false);
    }
    if (
      hubReportsWeekTipPinned &&
      !e.target.closest("#hub-reports-week-tooltip") &&
      !e.target.closest("[data-week-idx]") &&
      !e.target.closest("[data-month-idx]")
    ) {
      hideReportsWeekTooltip();
    }
  });

  // Close drawer & hover-close buttons
  document.querySelectorAll("[data-hub-close-drawer]").forEach((btn) => {
    btn.addEventListener("click", () => setHubLeftDrawer(null));
  });
  hubCenterTasksCloseBtn?.addEventListener("click", () => {
    hubCenterTasksDismissed = true;
    if (hubCenterTasksEl) hubCenterTasksEl.hidden = true;
    saveViewState();
  });
  hubChatCloseBtn?.addEventListener("click", () => setHubChatOpen(false));
  hubCenterTasksList?.addEventListener("click", (e) => {
    const toggleBtn = e.target.closest("[data-hub-center-toggle]");
    if (!toggleBtn) return;
    toggleHubTaskDone(toggleBtn.dataset.hubCenterToggle || "");
  });

  // Audio Mixer Events
  hubAudioStopAllBtn?.addEventListener("click", () => stopAllHubAmbientSounds());
  hubAudioList?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-hub-sound-toggle]");
    if (!btn) return;
    const id = btn.dataset.hubSoundToggle;
    if (hubSoundNodes.has(id)) stopHubAmbientSound(id);
    else startHubAmbientSound(id);
  });
  hubAudioList?.addEventListener("input", (e) => {
    const slider = e.target.closest("[data-hub-sound-vol]");
    if (!slider) return;
    const id = slider.dataset.hubSoundVol;
    const vol = Math.max(0, Math.min(1, (Number(slider.value) || 0) / 100));
    hubSoundVolumes.set(id, vol);
    const active = hubSoundNodes.get(id);
    if (active && hubAudioCtx) {
      try {
        active.gain.gain.setTargetAtTime(vol, hubAudioCtx.currentTime, 0.04);
      } catch (_) {}
    }
  });

  // Call Drawer 4-Button Pill (Mic, Cam, Screen Share, End Call)
  hubCallMicBtn?.addEventListener("click", () => toggleLocalMedia("audio"));
  hubCallCamBtn?.addEventListener("click", () => toggleLocalMedia("video"));
  hubCallScreenBtn?.addEventListener("click", () => toggleHubScreenShare());
  hubCallEndBtn?.addEventListener("click", () => {
    stopHubScreenShareTracksOnly();
    endCall(true, "", true);
    setHubLeftDrawer(null);
    updateCallUI();
  });

  // Room Settings Events
  hubSettingsLockBtn?.addEventListener("click", () => {
    const isHost = Boolean(currentUser?.userId && currentRoomState?.ownerId === currentUser.userId);
    if (!isHost) {
      showHubSettingsFeedback("Only the room host can lock or unlock this room.", true);
      return;
    }
    const nextLocked = currentRoomState.isLocked === false;
    emitHubSettingsUpdate(
      { isLocked: nextLocked },
      nextLocked ? "Room locked." : "Room unlocked — open to join."
    );
  });
  hubBgPresetsEl?.addEventListener("click", (e) => {
    const sw = e.target.closest(".hub-bg-swatch");
    if (!sw) return;
    const preset = sw.dataset.hubBg || "";
    applyHubBackground(preset);
    emitHubSettingsUpdate({ hubBackground: preset }, "Background updated.");
  });
  hubSettingsBgApplyBtn?.addEventListener("click", () => {
    const url = String(hubSettingsBgUrl?.value || "").trim();
    if (!url || !/^https?:\/\//i.test(url)) {
      showHubSettingsFeedback("Enter a valid http:// or https:// image URL.", true);
      return;
    }
    applyHubBackground(url);
    emitHubSettingsUpdate({ hubBackground: url }, "Background updated.");
  });
  hubSettingsBgUploadBtn?.addEventListener("click", () => hubSettingsBgFile?.click());
  hubSettingsBgFile?.addEventListener("change", () => {
    const file = hubSettingsBgFile.files?.[0];
    hubSettingsBgFile.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > 1100000) {
      showHubSettingsFeedback("Choose an image under 1.1 MB.", true);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      applyHubBackground(dataUrl);
      emitHubSettingsUpdate({ hubBackground: dataUrl }, "Background uploaded.");
    };
    reader.readAsDataURL(file);
  });
  hubSettingsBgResetBtn?.addEventListener("click", () => {
    if (hubSettingsBgUrl) hubSettingsBgUrl.value = "";
    applyHubBackground("");
    emitHubSettingsUpdate({ hubBackground: "" }, "Reset to default wallpaper.");
  });
  hubSettingsSaveBtn?.addEventListener("click", () => {
    const isHost = Boolean(currentUser?.userId && currentRoomState?.ownerId === currentUser.userId);
    const payload = {
      roomDescription: String(hubSettingsDescInput?.value || "").trim(),
      hubBackground: hubSelectedBg,
    };
    if (isHost) {
      const nameVal = String(hubSettingsNameInput?.value || "").trim();
      if (!nameVal) {
        showHubSettingsFeedback("Room name cannot be empty.", true);
        return;
      }
      payload.roomName = nameVal;
    }
    emitHubSettingsUpdate(payload, "Room details saved.");
  });

  // Task Manager Drawer Events (3-stage composer, tag popover, drag/drop, ... menu)
  hubTaskTagBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setHubTaskTagPopoverOpen(Boolean(hubTaskTagPopover && hubTaskTagPopover.hidden));
  });
  hubTaskTagClear?.addEventListener("click", (e) => {
    e.stopPropagation();
    hubSelectedTaskTag = "";
    hubSelectedTaskTagColor = "";
    if (hubTaskTagInput) hubTaskTagInput.value = "";
    syncHubTaskTagUI();
  });
  hubTaskTagPopover?.addEventListener("click", (e) => {
    const opt = e.target.closest("[data-task-tag-preset]");
    if (!opt) return;
    hubSelectedTaskTag = String(opt.dataset.taskTagPreset || "").trim().slice(0, 20);
    hubSelectedTaskTagColor = String(opt.dataset.tagColor || "#a498ff");
    if (hubTaskTagInput) hubTaskTagInput.value = hubSelectedTaskTag;
    syncHubTaskTagUI();
    setHubTaskTagPopoverOpen(false);
  });
  hubTaskTagInput?.addEventListener("input", () => {
    hubSelectedTaskTag = String(hubTaskTagInput.value || "").trim().slice(0, 20);
    hubSelectedTaskTagColor = hubSelectedTaskTag ? getTaskTagColor(hubSelectedTaskTag) : "";
    syncHubTaskTagUI();
  });
  hubTaskTagInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      setHubTaskTagPopoverOpen(false);
      hubTaskTextInput?.focus();
    }
  });

  hubTaskAddForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = hubTaskTextInput?.value || "";
    if (!text.trim()) {
      hubTaskTextInput?.focus();
      return;
    }
    addHubTask(text, {
      priority: "medium",
      tag: hubSelectedTaskTag,
      tagColor: hubSelectedTaskTagColor,
      status: "todo",
    });
    if (hubTaskTextInput) hubTaskTextInput.value = "";
    setHubTaskTagPopoverOpen(false);
    hubTaskTextInput?.focus();
  });

  hubTaskManageList?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-hub-task-action]");
    if (!btn) return;
    const item = btn.closest("[data-hub-task-id]");
    const id = item?.dataset?.hubTaskId || "";
    const action = btn.dataset.hubTaskAction;
    if (!id) return;
    const idx = hubTasks.findIndex((t) => t.id === id);
    if (idx === -1) return;

    if (action === "toggle") {
      closeHubTaskMenuPortal();
      toggleHubTaskDone(id);
    } else if (action === "menu") {
      e.stopPropagation();
      openHubTaskMenuPortal(id, btn);
    } else if (action === "cancel-edit") {
      hubEditingTaskId = null;
      renderHubTasksUI();
    } else if (action === "save-edit") {
      const editInput = item.querySelector("[data-hub-task-edit-input]");
      const nextText = String(editInput?.value || "").trim().slice(0, 120);
      if (nextText) hubTasks[idx].text = nextText;
      hubEditingTaskId = null;
      saveHubTasks();
      renderHubTasksUI();
    }
  });

  // Drag-and-drop reordering & moving between To do, In progress, and Done
  hubTaskManageList?.addEventListener("dragstart", (e) => {
    const item = e.target.closest("[data-hub-task-id]");
    if (!item || hubEditingTaskId === item.dataset.hubTaskId) return;
    closeHubTaskMenuPortal();
    hubDraggingTaskId = item.dataset.hubTaskId || "";
    item.classList.add("is-dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", hubDraggingTaskId);
    }
  });
  hubTaskManageList?.addEventListener("dragend", () => {
    hubDraggingTaskId = "";
    hubTaskManageList.querySelectorAll(".is-dragging, .is-drag-over").forEach((el) => {
      el.classList.remove("is-dragging", "is-drag-over");
    });
  });
  hubTaskManageList?.addEventListener("dragover", (e) => {
    if (!hubDraggingTaskId) return;
    const group = e.target.closest("[data-task-drop-status]");
    if (!group) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    hubTaskManageList.querySelectorAll(".is-drag-over").forEach((el) => {
      if (el !== group) el.classList.remove("is-drag-over");
    });
    group.classList.add("is-drag-over");
  });
  hubTaskManageList?.addEventListener("drop", (e) => {
    if (!hubDraggingTaskId) return;
    const group = e.target.closest("[data-task-drop-status]");
    if (!group) return;
    e.preventDefault();
    const targetStatus = group.dataset.taskDropStatus;
    const fromIdx = hubTasks.findIndex((t) => t.id === hubDraggingTaskId);
    if (fromIdx === -1) return;
    const [moved] = hubTasks.splice(fromIdx, 1);
    moved.status = targetStatus === "todo" || targetStatus === "in_progress" || targetStatus === "done" ? targetStatus : moved.status;
    moved.done = moved.status === "done";
    const overItem = e.target.closest("[data-hub-task-id]");
    const overId = overItem?.dataset?.hubTaskId;
    if (overId && overId !== moved.id) {
      const targetIdx = hubTasks.findIndex((t) => t.id === overId);
      if (targetIdx !== -1) hubTasks.splice(targetIdx, 0, moved);
      else hubTasks.push(moved);
    } else {
      hubTasks.unshift(moved);
    }
    hubDraggingTaskId = "";
    saveHubTasks();
    renderHubTasksUI();
  });

  hubTaskManageList?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches("[data-hub-task-edit-input]")) {
      e.preventDefault();
      e.target.closest(".hub-task-edit-row")?.querySelector('[data-hub-task-action="save-edit"]')?.click();
    }
  });

  window.__jammingHandleHubStudyEscape = () => {
    if (window.__jammingHandleStudyEscape?.()) return true;
    if (!isHubModeActive()) return false;
    if (hubOpenTaskMenuId) {
      closeHubTaskMenuPortal();
      return true;
    }
    if (hubTaskTagPopover && !hubTaskTagPopover.hidden) {
      setHubTaskTagPopoverOpen(false);
      return true;
    }
    if (hubReportsWeekTipAnchor) {
      hideReportsWeekTooltip();
      return true;
    }
    if (diIsExpanded) {
      setDynamicIslandExpanded(false);
      return true;
    }
    if (hubSoundPopover && !hubSoundPopover.hidden) {
      setHubSoundPopoverOpen(false);
      return true;
    }
    if (hubActiveLeftDrawer) {
      setHubLeftDrawer(null);
      return true;
    }
    if (hubIsChatOpen) {
      setHubChatOpen(false);
      return true;
    }
    if (hubIsStudyOpen) {
      setHubStudyOpen(false, { preserveSession: isCompactHubViewport() });
      return true;
    }
    return false;
  };

  viewStateProvider = () => {
    const studySnap = window.__jammingStudyPersistence?.getState?.() || {};
    return {
      roomMode: isHubModeActive() ? "hub" : "watch",
      studyOpen: hubIsStudyOpen,
      studyTab: studySnap.studyTab || "timer",
      studyView: studySnap.studyView || "hub",
      studySubjectId: studySnap.studySubjectId || null,
      leftDrawer: hubActiveLeftDrawer || null,
      reportsMode: hubReportsMode || "day",
      chatOpen: hubIsChatOpen,
      lastFocusedPanel: hubLastFocusedPanel || null,
      centerTasksHidden: hubCenterTasksDismissed,
    };
  };

  // Clean public hook for Study Focus Interface
  window.__jammingRoomHub = {
    addTask: (text, opts) => addHubTask(text, opts),
    setStudyOpen: (open) => setHubStudyOpen(open),
    openDrawer: (key, forceOpen = false) => setHubLeftDrawer(key, forceOpen),
    openChat: (open = true) => setHubChatOpen(open),
    refreshReports: () => {
      renderHubReportsUI();
      fetchHubStudyReports();
    },
    isHubMode: () => isHubModeActive(),
    getActiveRoomCode: () => activeRoomCode,
    getStudyHookElement: () => roomHubStudyHook,
  };

  // =========================================================================
  // CENTER STUDY FOCUS CONTROLLER (Tabs, Focus Session, Live Group Grid)
  // =========================================================================
  const studyCardEl = document.getElementById("study-card");
  const studyDateLabel = document.getElementById("study-date-label");
  const studyDailyTotalEl = document.getElementById("study-daily-total");
  const studyCloseBtn = document.getElementById("study-close-btn");
  const studyFocusCloseBtn = document.getElementById("study-focus-close-btn");
  const studyRowMenuPortal = document.getElementById("study-row-menu-portal");
  const studyHubView = document.getElementById("study-hub-view");
  const studyFocusView = document.getElementById("study-focus-view");
  const studyPanelsScroll = studyHubView?.querySelector(".study-panels-scroll") || null;
  const studyTabsTrack = document.getElementById("study-tabs-track");
  const studyTabBtns = document.querySelectorAll(".study-tab-btn");
  const studyTabPanels = {
    timer: document.getElementById("study-panel-timer"),
    books: document.getElementById("study-panel-books"),
    insights: document.getElementById("study-panel-insights"),
    events: document.getElementById("study-panel-events"),
  };

  const studySubjectsList = document.getElementById("study-subjects-list");
  const studyAddSubjectForm = document.getElementById("study-add-subject-form");
  const studyAddSubjectInput = document.getElementById("study-add-subject-input");
  const studyAddSubjectCancel = document.getElementById("study-add-subject-cancel");
  const studyOpenAddSubjectBtn = document.getElementById("study-open-add-subject-btn");

  const studyAddTodoForm = document.getElementById("study-add-todo-form");
  const studyAddTodoInput = document.getElementById("study-add-todo-input");
  const studyAddTodoCancel = document.getElementById("study-add-todo-cancel");
  const studyOpenAddTodoBtn = document.getElementById("study-open-add-todo-btn");

  // Local PDF-only reader elements
  const studyPdfDropzone = document.getElementById("study-pdf-dropzone");
  const studyPdfFileInput = document.getElementById("study-pdf-file-input");
  const studyPdfUploadBtn = document.getElementById("study-pdf-upload-btn");
  const studyPdfFeedback = document.getElementById("study-pdf-feedback");
  const studyPdfList = document.getElementById("study-pdf-list");
  const studyPdfEmpty = document.getElementById("study-pdf-empty");
  const studyPdfViewerShell = document.getElementById("study-pdf-viewer-shell");
  const studyPdfModalBackdrop = document.getElementById("study-pdf-modal-backdrop");
  const studyPdfActiveName = document.getElementById("study-pdf-active-name");
  const studyPdfPrevPageBtn = document.getElementById("study-pdf-prev-page");
  const studyPdfNextPageBtn = document.getElementById("study-pdf-next-page");
  const studyPdfPageInput = document.getElementById("study-pdf-page-input");
  const studyPdfZoomOutBtn = document.getElementById("study-pdf-zoom-out");
  const studyPdfZoomInBtn = document.getElementById("study-pdf-zoom-in");
  const studyPdfZoomLabel = document.getElementById("study-pdf-zoom-label");
  const studyPdfExpandBtn = document.getElementById("study-pdf-expand-btn");
  let studyPdfIframe = document.getElementById("study-pdf-iframe");
  let studyPdfEmbed = document.getElementById("study-pdf-embed");
  const studyPdfCanvasWrap = document.getElementById("study-pdf-canvas-wrap");
  const studyPdfCanvas = document.getElementById("study-pdf-canvas");
  const studyPdfFallback = document.getElementById("study-pdf-fallback");
  const studyPdfOpenTabLink = document.getElementById("study-pdf-open-tab-link");

  const studyInsightTotal = document.getElementById("study-insight-total");
  const studyInsightTop = document.getElementById("study-insight-top");
  const studyBreakdownList = document.getElementById("study-breakdown-list");

  // Room Events elements (Interactive Calendar + Holidays + Room Events)
  const studyEventsCalLabel = document.getElementById("study-events-cal-label");
  const studyEventsPrevMonthBtn = document.getElementById("study-events-prev-month");
  const studyEventsNextMonthBtn = document.getElementById("study-events-next-month");
  const studyEventsCalGrid = document.getElementById("study-events-cal-grid");
  const studyEventsSelectedLabel = document.getElementById("study-events-selected-label");
  const studyEventsSelectedCount = document.getElementById("study-events-selected-count");
  const studyEventsSelectedHolidays = document.getElementById("study-events-selected-holidays");
  const studyEventsSelectedList = document.getElementById("study-events-selected-list");
  const studyEventsSelectedEmpty = document.getElementById("study-events-selected-empty");
  const studyEventsAddForm = document.getElementById("study-events-add-form");
  const studyEventTitleInput = document.getElementById("study-event-title-input");
  const studyEventDateInput = document.getElementById("study-event-date-input");
  const studyEventTimeInput = document.getElementById("study-event-time-input");
  const studyEventsFeedback = document.getElementById("study-events-feedback");
  const studyEventsUpcomingCount = document.getElementById("study-events-upcoming-count");
  const studyEventsUpcomingList = document.getElementById("study-events-upcoming-list");
  const studyEventsEmpty = document.getElementById("study-events-empty");
  const studyEventsPastSection = document.getElementById("study-events-past-section");
  const studyEventsPastCount = document.getElementById("study-events-past-count");
  const studyEventsPastList = document.getElementById("study-events-past-list");

  const studyFocusSubjectName = document.getElementById("study-focus-subject-name");
  const studyFocusSubjectTime = document.getElementById("study-focus-subject-time");
  const studyFocusBackBtn = document.getElementById("study-focus-back-btn");
  const studyFocusGridToggleBtn = document.getElementById("study-focus-grid-toggle-btn");
  const studyFocusMoreBtn = document.getElementById("study-focus-more-btn");
  const studyMoreMenu = document.getElementById("study-more-menu");
  const studyFeaturesPopover = document.getElementById("study-features-popover");
  const studyFeatThemeLabel = document.getElementById("study-feat-theme-label");
  const studyFeatWakeLockLabel = document.getElementById("study-feat-wakelock-label");
  const studyFeatHideOthersLabel = document.getElementById("study-feat-hideothers-label");
  const studyFeatPrimaryLabel = document.getElementById("study-feat-primary-label");
  const studyFocusLabel = document.getElementById("study-focus-label");
  const studyFocusSessionTime = document.getElementById("study-focus-session-time");
  const studyPomodoroBar = document.getElementById("study-pomodoro-bar");
  const studyPomoCustomInput = document.getElementById("study-pomo-custom-input");
  const studyFocusPauseBtn = document.getElementById("study-focus-pause-btn");
  const studyFocusStopBtn = document.getElementById("study-focus-stop-btn");
  const studySelfAvatarWrap = document.getElementById("study-self-avatar-wrap");
  const studyFocusSelfAvatar = document.getElementById("study-focus-self-avatar");
  const studySelfLampBadge = document.getElementById("study-self-lamp-badge");
  const studyFocusSelfDaily = document.getElementById("study-focus-self-daily");
  const studyTimelinePanel = document.getElementById("study-timeline-panel");
  const studyTimelineList = document.getElementById("study-timeline-list");
  const studyTimelineCloseBtn = document.getElementById("study-timeline-close-btn");
  const studyGroupSection = document.getElementById("study-group-section");
  const studyGroupRoomName = document.getElementById("study-group-room-name");
  const studyGroupCount = document.getElementById("study-group-count");
  const studyGroupGrid = document.getElementById("study-group-grid");
  const studyCalcWidget = document.getElementById("study-calc-widget");
  const studyCalcDragHandle = document.getElementById("study-calc-drag-handle");
  const studyCalcCloseBtn = document.getElementById("study-calc-close-btn");
  const studyCalcDisplay = document.getElementById("study-calc-display");
  const studyCalcKeys = document.getElementById("study-calc-keys");

  const STUDY_THEMES = [
    {
      key: "indigo",
      label: "Indigo",
      accent: "#7c6cf0",
      accentRgb: "124, 108, 240",
      accentBright: "#a498ff",
      accentBrightRgb: "164, 152, 255",
      accentDeepRgb: "84, 68, 200",
      accentSoft: "#eae6ff",
      accentTint: "rgba(124, 108, 240, 0.16)",
      surfaceTintRgb: "16, 22, 47",
    },
    {
      key: "slate",
      label: "Slate",
      accent: "#64748b",
      accentRgb: "100, 116, 139",
      accentBright: "#94a3b8",
      accentBrightRgb: "148, 163, 184",
      accentDeepRgb: "71, 85, 105",
      accentSoft: "#e2e8f0",
      accentTint: "rgba(100, 116, 139, 0.18)",
      surfaceTintRgb: "20, 26, 36",
    },
    {
      key: "ocean",
      label: "Ocean",
      accent: "#3898ce",
      accentRgb: "56, 152, 206",
      accentBright: "#67c3f3",
      accentBrightRgb: "103, 195, 243",
      accentDeepRgb: "30, 111, 163",
      accentSoft: "#e0f2fe",
      accentTint: "rgba(56, 152, 206, 0.17)",
      surfaceTintRgb: "11, 28, 44",
    },
    {
      key: "emerald",
      label: "Emerald",
      accent: "#34b48c",
      accentRgb: "52, 180, 140",
      accentBright: "#6ee7b7",
      accentBrightRgb: "110, 231, 183",
      accentDeepRgb: "30, 135, 104",
      accentSoft: "#d1fae5",
      accentTint: "rgba(52, 180, 140, 0.16)",
      surfaceTintRgb: "10, 32, 28",
    },
    {
      key: "amber",
      label: "Amber",
      accent: "#d99b3e",
      accentRgb: "217, 155, 62",
      accentBright: "#f4be6b",
      accentBrightRgb: "244, 190, 107",
      accentDeepRgb: "169, 114, 34",
      accentSoft: "#fef3c7",
      accentTint: "rgba(217, 155, 62, 0.16)",
      surfaceTintRgb: "36, 26, 14",
    },
  ];
  const STUDY_PREFS_KEY = "jamming_study_prefs_v1";

  const STUDY_STARTER_SUBJECTS = [
    { id: "sub_math", name: "Mathematics", seconds: 0 },
    { id: "sub_cs", name: "Computer Science", seconds: 0 },
    { id: "sub_read", name: "Reading", seconds: 0 },
    { id: "sub_rev", name: "Revision", seconds: 0 },
  ];

  let studyData = {
    subjects: STUDY_STARTER_SUBJECTS.map((s) => ({ ...s })),
    books: [],
    planner: [],
    sessions: [],
  };
  let studyActiveDateKey = getLocalStudyDateKey();
  let pendingStudyRolloverSync = null;
  let studyLoadedKey = "";
  let studyActiveTab = "timer";
  let studyOpenRowMenuId = null;
  let studyEditingSubjectId = null;
  let studyActiveSubjectId = null;
  let studySessionAccumulatedSec = 0;
  let studySessionSavedInActiveRun = 0;
  let studySessionStartedAt = null;
  let studySessionWallStartedAt = null;
  let studyIsStudying = false;
  let studyAllowTabSwitch = false;
  let studyVisibilityListenersBound = false;
  let studyTickInterval = null;
  let studyRemoteTickInterval = null;
  let studyRoomEvents = [];
  let studyRoomEventsRoomKey = "";
  let studyEventsFeedbackTimer = null;
  let studyThemeUserSelected = false;
  const _initEvtNow = new Date();
  let studyEventsViewYear = _initEvtNow.getFullYear();
  let studyEventsViewMonth = _initEvtNow.getMonth();
  let studyEventsSelectedDate = getLocalStudyDateKey();

  // Built-in Indian National/Festival Holidays + Global Occasions Dataset
  const STUDY_HOLIDAYS_FIXED = {
    "01-01": [{ name: "New Year's Day", kind: "occasion" }],
    "01-14": [{ name: "Makar Sankranti / Pongal", kind: "holiday" }],
    "01-26": [{ name: "Republic Day", kind: "holiday" }],
    "02-14": [{ name: "Valentine's Day", kind: "occasion" }],
    "03-08": [{ name: "International Women's Day", kind: "occasion" }],
    "04-22": [{ name: "Earth Day", kind: "occasion" }],
    "05-01": [{ name: "Labour Day", kind: "occasion" }],
    "08-15": [{ name: "Independence Day", kind: "holiday" }],
    "09-05": [{ name: "Teachers' Day", kind: "occasion" }],
    "10-02": [{ name: "Gandhi Jayanti", kind: "holiday" }],
    "10-31": [{ name: "Halloween", kind: "occasion" }],
    "11-14": [{ name: "Children's Day", kind: "occasion" }],
    "12-25": [{ name: "Christmas Day", kind: "holiday" }],
    "12-31": [{ name: "New Year's Eve", kind: "occasion" }],
  };

  const STUDY_HOLIDAYS_BY_YEAR = {
    2025: {
      "02-26": [{ name: "Maha Shivratri", kind: "holiday" }],
      "03-14": [{ name: "Holi", kind: "holiday" }],
      "03-31": [{ name: "Eid al-Fitr", kind: "holiday" }],
      "04-06": [{ name: "Ram Navami", kind: "holiday" }],
      "06-07": [{ name: "Eid al-Adha", kind: "holiday" }],
      "08-09": [{ name: "Raksha Bandhan", kind: "holiday" }],
      "08-16": [{ name: "Janmashtami", kind: "holiday" }],
      "08-27": [{ name: "Ganesh Chaturthi", kind: "holiday" }],
      "10-02": [{ name: "Dussehra", kind: "holiday" }],
      "10-20": [{ name: "Diwali", kind: "holiday" }],
      "11-05": [{ name: "Guru Nanak Jayanti", kind: "holiday" }],
    },
    2026: {
      "02-15": [{ name: "Maha Shivratri", kind: "holiday" }],
      "03-04": [{ name: "Holi", kind: "holiday" }],
      "03-21": [{ name: "Eid al-Fitr", kind: "holiday" }],
      "03-26": [{ name: "Ram Navami", kind: "holiday" }],
      "05-27": [{ name: "Eid al-Adha", kind: "holiday" }],
      "08-28": [{ name: "Raksha Bandhan", kind: "holiday" }],
      "09-04": [{ name: "Janmashtami", kind: "holiday" }],
      "09-14": [{ name: "Ganesh Chaturthi", kind: "holiday" }],
      "10-20": [{ name: "Dussehra", kind: "holiday" }],
      "11-08": [{ name: "Diwali", kind: "holiday" }],
      "11-24": [{ name: "Guru Nanak Jayanti", kind: "holiday" }],
    },
    2027: {
      "03-06": [{ name: "Maha Shivratri", kind: "holiday" }],
      "03-22": [{ name: "Holi", kind: "holiday" }],
      "03-10": [{ name: "Eid al-Fitr", kind: "holiday" }],
      "04-15": [{ name: "Ram Navami", kind: "holiday" }],
      "05-17": [{ name: "Eid al-Adha", kind: "holiday" }],
      "08-17": [{ name: "Raksha Bandhan", kind: "holiday" }],
      "08-25": [{ name: "Janmashtami", kind: "holiday" }],
      "09-04": [{ name: "Ganesh Chaturthi", kind: "holiday" }],
      "10-09": [{ name: "Dussehra", kind: "holiday" }],
      "10-29": [{ name: "Diwali", kind: "holiday" }],
      "11-14": [{ name: "Guru Nanak Jayanti", kind: "holiday" }],
    },
    2028: {
      "02-23": [{ name: "Maha Shivratri", kind: "holiday" }],
      "03-11": [{ name: "Holi", kind: "holiday" }],
      "02-27": [{ name: "Eid al-Fitr", kind: "holiday" }],
      "04-03": [{ name: "Ram Navami", kind: "holiday" }],
      "05-05": [{ name: "Eid al-Adha", kind: "holiday" }],
      "08-05": [{ name: "Raksha Bandhan", kind: "holiday" }],
      "08-13": [{ name: "Janmashtami", kind: "holiday" }],
      "08-23": [{ name: "Ganesh Chaturthi", kind: "holiday" }],
      "09-27": [{ name: "Dussehra", kind: "holiday" }],
      "10-17": [{ name: "Diwali", kind: "holiday" }],
      "11-02": [{ name: "Guru Nanak Jayanti", kind: "holiday" }],
    },
  };

  function getStudyHolidaysForDate(dateKey) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey || "")) return [];
    const yr = dateKey.slice(0, 4);
    const md = dateKey.slice(5);
    const out = [];
    const fixed = STUDY_HOLIDAYS_FIXED[md];
    if (Array.isArray(fixed)) out.push(...fixed);
    const yrList = STUDY_HOLIDAYS_BY_YEAR[yr]?.[md];
    if (Array.isArray(yrList)) out.push(...yrList);
    return out;
  }
  let studyPdfItems = [];
  let studyActivePdfId = null;
  let studyPdfExpanded = false;
  let studyPdfHomeParent = null;
  let studyPdfHomeNextSibling = null;
  let studyPdfFeedbackTimer = null;
  let studyPdfUseEmbedFallback = false;
  let studyPdfJsRenderTask = null;
  let studyGroupVisible = true;
  let studyFeaturesOpen = false;
  let studyMoreMenuOpen = false;
  let studyLocalActivity = null;
  let studyLastActivityKey = "";
  let studyLocalCamStream = null;
  let studyLocalMicStream = null;
  let studyCamOn = false;
  let studyMicOn = false;
  const studyPeers = new Map();
  const studyRemoteStreams = new Map();
  const studyTileMediaEls = new Map();
  let studyActivityTooltipEl = null;
  let studyActivityTooltipAnchor = null;
  let studyActivityTooltipPinned = false;
  let studyClockMode = "stopwatch";
  let studyPomodoroMinutes = 25;
  let studyPrimaryTimer = "session";
  let studyHideOthers = false;
  let studyTheme = "indigo";
  let studyTimelineVisible = false;
  let studyWakeLockSentinel = null;
  let studyWakeLockWanted = false;
  let studyCalcExpr = "0";
  let studyCalcJustEvaluated = false;
  const studyRemoteStates = new Map();

  function formatStudyHms(totalSec, compactHours = false) {
    const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
    const h = Math.floor(safe / 3600);
    const m = Math.floor((safe % 3600) / 60);
    const s = safe % 60;
    const hh = compactHours ? String(h) : String(h).padStart(2, "0");
    return `${hh}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function formatStudyDateLabel() {
    const now = new Date();
    const day = now.toLocaleDateString(undefined, { weekday: "short" });
    const dd = String(now.getDate()).padStart(2, "0");
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    return `${day}, ${dd}/${mm}`;
  }

  function getStudyStorageKey(dateKey = getLocalStudyDateKey()) {
    const uid = currentUser?.userId || "guest";
    return `jamming_study_v1:${uid}:${dateKey}`;
  }

  function flushPendingStudyRolloverSync() {
    if (!pendingStudyRolloverSync || !currentUser?.userId) return;
    const { dateKey, seconds } = pendingStudyRolloverSync;
    pendingStudyRolloverSync = null;
    if (seconds > 0 && dateKey) {
      syncStudyLogToServer(seconds, true, dateKey);
    }
  }

  function findLatestPreviousStudyEntry(uid, todayKey) {
    const prefix = `jamming_study_v1:${uid}:`;
    let latestKey = "";
    let latestDate = "";
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(prefix)) continue;
        const dKey = k.slice(prefix.length);
        if (/^\d{4}-\d{2}-\d{2}$/.test(dKey) && dKey < todayKey && dKey > latestDate) {
          latestDate = dKey;
          latestKey = k;
        }
      }
      if (!latestKey) return null;
      const parsed = JSON.parse(localStorage.getItem(latestKey) || "null");
      return parsed && typeof parsed === "object" ? { dateKey: latestDate, parsed } : null;
    } catch (_) {
      return null;
    }
  }

  function loadStudyData() {
    const todayKey = getLocalStudyDateKey();
    const uid = currentUser?.userId || "guest";
    const key = getStudyStorageKey(todayKey);
    studyActiveDateKey = todayKey;
    studyLoadedKey = key;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        const embeddedDate =
          typeof parsed?.dateKey === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.dateKey)
            ? parsed.dateKey
            : todayKey;
        const normalizedSubjects =
          Array.isArray(parsed?.subjects) && parsed.subjects.length > 0
            ? parsed.subjects
                .filter((s) => s && typeof s.name === "string")
                .map((s) => ({
                  id: String(s.id || `sub_${Math.random().toString(36).slice(2, 8)}`),
                  name: s.name.slice(0, 48),
                  seconds: clampDailyStudySeconds(s.seconds),
                }))
            : STUDY_STARTER_SUBJECTS.map((s) => ({ ...s }));

        if (embeddedDate !== todayKey) {
          const prevTotal = clampDailyStudySeconds(
            normalizedSubjects.reduce((sum, s) => sum + s.seconds, 0)
          );
          if (prevTotal > 0) {
            if (currentUser?.userId) syncStudyLogToServer(prevTotal, true, embeddedDate);
            else pendingStudyRolloverSync = { dateKey: embeddedDate, seconds: prevTotal };
          }
          studyData = {
            dateKey: todayKey,
            subjects: normalizedSubjects.map((s) => ({ ...s, seconds: 0 })),
            books: Array.isArray(parsed?.books) ? parsed.books : [],
            planner: Array.isArray(parsed?.planner) ? parsed.planner : [],
            sessions: [],
          };
          saveStudyData();
          return;
        }

        studyData = {
          dateKey: todayKey,
          subjects: normalizedSubjects,
          books: Array.isArray(parsed?.books) ? parsed.books : [],
          planner: Array.isArray(parsed?.planner) ? parsed.planner : [],
          sessions: Array.isArray(parsed?.sessions) ? parsed.sessions : [],
        };
        flushPendingStudyRolloverSync();
        return;
      }
    } catch (_) {}

    const prevEntry = findLatestPreviousStudyEntry(uid, todayKey);
    if (prevEntry?.parsed) {
      const prevSubjects =
        Array.isArray(prevEntry.parsed.subjects) && prevEntry.parsed.subjects.length > 0
          ? prevEntry.parsed.subjects
              .filter((s) => s && typeof s.name === "string")
              .map((s) => ({
                id: String(s.id || `sub_${Math.random().toString(36).slice(2, 8)}`),
                name: s.name.slice(0, 48),
                seconds: clampDailyStudySeconds(s.seconds),
              }))
          : STUDY_STARTER_SUBJECTS.map((s) => ({ ...s }));
      const prevTotal = clampDailyStudySeconds(
        prevSubjects.reduce((sum, s) => sum + s.seconds, 0)
      );
      if (prevTotal > 0) {
        if (currentUser?.userId) syncStudyLogToServer(prevTotal, true, prevEntry.dateKey);
        else pendingStudyRolloverSync = { dateKey: prevEntry.dateKey, seconds: prevTotal };
      }
      studyData = {
        dateKey: todayKey,
        subjects: prevSubjects.map((s) => ({ ...s, seconds: 0 })),
        books: Array.isArray(prevEntry.parsed.books) ? prevEntry.parsed.books : [],
        planner: Array.isArray(prevEntry.parsed.planner) ? prevEntry.parsed.planner : [],
        sessions: [],
      };
      saveStudyData();
      return;
    }

    studyData = {
      dateKey: todayKey,
      subjects: STUDY_STARTER_SUBJECTS.map((s) => ({ ...s })),
      books: [],
      planner: [],
      sessions: [],
    };
    saveStudyData();
  }

  function loadStudyPrefs() {
    try {
      const raw = localStorage.getItem(STUDY_PREFS_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (STUDY_THEMES.some((t) => t.key === p?.theme)) studyTheme = p.theme;
      studyThemeUserSelected = Boolean(p?.themeUserSelected);
      if (Number.isFinite(Number(p?.pomodoroMinutes))) {
        studyPomodoroMinutes = Math.max(1, Math.min(240, Math.floor(Number(p.pomodoroMinutes))));
      }
      if (p?.primaryTimer === "daily" || p?.primaryTimer === "session") studyPrimaryTimer = p.primaryTimer;
      studyHideOthers = Boolean(p?.hideOthers);
      studyAllowTabSwitch = Boolean(p?.allowTabSwitch);
    } catch (_) {}
  }

  function saveStudyPrefs() {
    try {
      localStorage.setItem(
        STUDY_PREFS_KEY,
        JSON.stringify({
          theme: studyTheme,
          themeUserSelected: studyThemeUserSelected,
          pomodoroMinutes: studyPomodoroMinutes,
          primaryTimer: studyPrimaryTimer,
          hideOthers: studyHideOthers,
          allowTabSwitch: studyAllowTabSwitch,
        })
      );
    } catch (_) {}
  }

  function applyStudyThemeAndBadges() {
    const themeEntry = STUDY_THEMES.find((t) => t.key === studyTheme) || STUDY_THEMES[0];
    const rootEl = document.documentElement;
    if (rootEl) {
      rootEl.setAttribute("data-room-theme", themeEntry.key);
      rootEl.style.setProperty("--room-accent", themeEntry.accent);
      rootEl.style.setProperty("--room-accent-rgb", themeEntry.accentRgb);
      rootEl.style.setProperty("--room-accent-bright", themeEntry.accentBright);
      rootEl.style.setProperty("--room-accent-bright-rgb", themeEntry.accentBrightRgb);
      rootEl.style.setProperty("--room-accent-deep-rgb", themeEntry.accentDeepRgb);
      rootEl.style.setProperty("--room-accent-soft", themeEntry.accentSoft);
      rootEl.style.setProperty("--room-accent-tint", themeEntry.accentTint);
      rootEl.style.setProperty("--room-surface-tint-rgb", themeEntry.surfaceTintRgb);
    }
    if (section2) section2.setAttribute("data-room-theme", themeEntry.key);
    const roomHubContainer = document.getElementById("room-hub");
    if (roomHubContainer) roomHubContainer.setAttribute("data-room-theme", themeEntry.key);
    if (studyCardEl) studyCardEl.setAttribute("data-study-theme", themeEntry.key);
    const isRetroActive = document.body.classList.contains("theme-retro");
    document.body.classList.toggle(
      "has-custom-room-theme",
      !isRetroActive && Boolean(studyThemeUserSelected)
    );
    document.body.classList.remove("is-light-default-bg");
    if (typeof syncLightDefaultBgState === "function") syncLightDefaultBgState();

    // Sync Dynamic Island fallback palette to the active room theme
    if (typeof DI_DEFAULT_PALETTE === "object" && DI_DEFAULT_PALETTE) {
      DI_DEFAULT_PALETTE.accent = themeEntry.accentBright;
      DI_DEFAULT_PALETTE.accentRgb = themeEntry.accentBrightRgb;
      DI_DEFAULT_PALETTE.tintRgb = themeEntry.surfaceTintRgb;
      if (!diCurrentCoverKey && typeof applyDiPalette === "function") {
        applyDiPalette(DI_DEFAULT_PALETTE);
      }
    }

    if (studyFeatThemeLabel) studyFeatThemeLabel.textContent = themeEntry.label;
    if (studyFeatHideOthersLabel) studyFeatHideOthersLabel.textContent = studyHideOthers ? "On" : "Off";
    if (studyFeatPrimaryLabel) studyFeatPrimaryLabel.textContent = studyPrimaryTimer === "daily" ? "Daily" : "Session";
    const wakeSupported = Boolean(navigator?.wakeLock?.request);
    if (studyFeatWakeLockLabel) {
      studyFeatWakeLockLabel.textContent = !wakeSupported ? "N/A" : studyWakeLockWanted ? "On" : "Off";
    }
    const wakeBtn = studyFeaturesPopover?.querySelector('[data-study-feat="wakelock"]');
    if (wakeBtn) {
      wakeBtn.disabled = !wakeSupported;
      wakeBtn.classList.toggle("is-active", wakeSupported && studyWakeLockWanted);
    }
    studyFeaturesPopover?.querySelector('[data-study-feat="hideothers"]')?.classList.toggle("is-active", studyHideOthers);
    studyFeaturesPopover?.querySelector('[data-study-feat="timeline"]')?.classList.toggle("is-active", studyTimelineVisible);
    studyFeaturesPopover?.querySelector('[data-study-feat="stopwatch"]')?.classList.toggle("is-active", studyClockMode === "stopwatch");
    studyFeaturesPopover?.querySelector('[data-study-feat="calculator"]')?.classList.toggle("is-active", Boolean(studyCalcWidget && !studyCalcWidget.hidden));
    if (studyPomodoroBar) studyPomodoroBar.hidden = studyClockMode !== "timer";
    if (studyPomoCustomInput) studyPomoCustomInput.value = String(studyPomodoroMinutes);
    studyPomodoroBar?.querySelectorAll("[data-pomo-min]").forEach((btn) => {
      btn.classList.toggle("is-selected", Number(btn.dataset.pomoMin) === studyPomodoroMinutes);
    });
  }

  function closeStudyRowMenuPortal() {
    studyOpenRowMenuId = null;
    if (studyRowMenuPortal) {
      studyRowMenuPortal.hidden = true;
    }
    studySubjectsList?.querySelectorAll(".study-subject-row.is-menu-open").forEach((r) => {
      r.classList.remove("is-menu-open", "menu-open");
      r.querySelector(".study-dots-btn")?.setAttribute("aria-expanded", "false");
    });
  }

  function openStudyRowMenuPortal(subjectId, triggerBtn) {
    if (!studyRowMenuPortal || !studyCardEl || !triggerBtn) return;
    if (studyOpenRowMenuId === subjectId && !studyRowMenuPortal.hidden) {
      closeStudyRowMenuPortal();
      return;
    }
    closeStudyRowMenuPortal();
    studyOpenRowMenuId = subjectId;
    const row = triggerBtn.closest(".study-subject-row");
    row?.classList.add("is-menu-open", "menu-open");
    triggerBtn.setAttribute("aria-expanded", "true");
    studyRowMenuPortal.hidden = false;
    const cardRect = studyCardEl.getBoundingClientRect();
    const btnRect = triggerBtn.getBoundingClientRect();
    const menuW = studyRowMenuPortal.offsetWidth || 140;
    const menuH = studyRowMenuPortal.offsetHeight || 116;
    let top = btnRect.bottom - cardRect.top + 4;
    if (top + menuH > cardRect.height - 8 && btnRect.top - cardRect.top - menuH - 4 > 4) {
      top = btnRect.top - cardRect.top - menuH - 4;
    }
    let left = btnRect.right - cardRect.left - menuW;
    left = Math.max(8, Math.min(cardRect.width - menuW - 8, left));
    studyRowMenuPortal.style.top = `${Math.round(top)}px`;
    studyRowMenuPortal.style.left = `${Math.round(left)}px`;
  }

  function syncStudyMoreMenuUI() {
    if (!studyMoreMenu) return;
    const states = {
      camera: studyCamOn,
      mic: studyMicOn,
      allowTabSwitch: studyAllowTabSwitch,
    };
    Object.entries(states).forEach(([key, on]) => {
      const btn = studyMoreMenu.querySelector(`[data-study-more-toggle="${key}"]`);
      if (!btn) return;
      btn.classList.toggle("is-on", Boolean(on));
      btn.setAttribute("aria-checked", String(Boolean(on)));
    });
  }

  function setStudyMoreMenuOpen(open) {
    studyMoreMenuOpen = Boolean(open);
    if (studyMoreMenu) studyMoreMenu.hidden = !studyMoreMenuOpen;
    studyFocusMoreBtn?.setAttribute("aria-expanded", String(studyMoreMenuOpen));
    if (studyMoreMenuOpen) {
      hideStudyActivityTooltip();
      setStudyFeaturesOpen(false);
      syncStudyMoreMenuUI();
    }
  }

  function setStudyFeaturesOpen(open) {
    studyFeaturesOpen = Boolean(open);
    if (studyFeaturesPopover) studyFeaturesPopover.hidden = !studyFeaturesOpen;
    studyFocusGridToggleBtn?.setAttribute("aria-expanded", String(studyFeaturesOpen));
    if (studyFeaturesOpen) {
      hideStudyActivityTooltip();
      setStudyMoreMenuOpen(false);
      applyStudyThemeAndBadges();
    }
  }

  function showStudyPdfFeedback(msg, durationMs = 3400) {
    if (!studyPdfFeedback) return;
    clearTimeout(studyPdfFeedbackTimer);
    if (!msg) {
      studyPdfFeedback.textContent = "";
      studyPdfFeedback.hidden = true;
      return;
    }
    studyPdfFeedback.textContent = msg;
    studyPdfFeedback.hidden = false;
    if (durationMs > 0) {
      studyPdfFeedbackTimer = setTimeout(() => {
        if (studyPdfFeedback.textContent === msg) {
          studyPdfFeedback.textContent = "";
          studyPdfFeedback.hidden = true;
        }
      }, durationMs);
    }
  }

  function showStudyEventsFeedback(msg, durationMs = 3400) {
    if (!studyEventsFeedback) return;
    clearTimeout(studyEventsFeedbackTimer);
    if (!msg) {
      studyEventsFeedback.textContent = "";
      studyEventsFeedback.hidden = true;
      return;
    }
    studyEventsFeedback.textContent = msg;
    studyEventsFeedback.hidden = false;
    if (durationMs > 0) {
      studyEventsFeedbackTimer = setTimeout(() => {
        if (studyEventsFeedback.textContent === msg) {
          studyEventsFeedback.textContent = "";
          studyEventsFeedback.hidden = true;
        }
      }, durationMs);
    }
  }

  function formatStudyPdfBytes(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function revokeStudyPdfEntry(entry) {
    if (!entry?.url) return;
    try {
      URL.revokeObjectURL(entry.url);
    } catch (_) {}
    entry.url = "";
  }

  function revokeAllStudyPdfUrls() {
    studyPdfItems.forEach((entry) => revokeStudyPdfEntry(entry));
    studyPdfItems = [];
    studyActivePdfId = null;
  }

  function getActiveStudyPdf() {
    return studyPdfItems.find((item) => item.id === studyActivePdfId) || null;
  }

  function setStudyPdfExpanded(expanded) {
    if (!studyPdfViewerShell) return;
    const next = Boolean(expanded && getActiveStudyPdf());
    if (next === studyPdfExpanded) return;
    studyPdfExpanded = next;
    const roomHubContainer = document.getElementById("room-hub");
    if (studyPdfExpanded) {
      studyPdfHomeParent = studyPdfViewerShell.parentNode;
      studyPdfHomeNextSibling = studyPdfViewerShell.nextSibling;
      if (studyPdfModalBackdrop) studyPdfModalBackdrop.hidden = false;
      if (roomHubContainer) roomHubContainer.appendChild(studyPdfViewerShell);
      studyPdfViewerShell.classList.add("is-expanded");
      if (studyPdfExpandBtn) studyPdfExpandBtn.textContent = "Close";
    } else {
      studyPdfViewerShell.classList.remove("is-expanded");
      if (studyPdfModalBackdrop) studyPdfModalBackdrop.hidden = true;
      if (studyPdfHomeParent) {
        if (studyPdfHomeNextSibling && studyPdfHomeNextSibling.parentNode === studyPdfHomeParent) {
          studyPdfHomeParent.insertBefore(studyPdfViewerShell, studyPdfHomeNextSibling);
        } else {
          studyPdfHomeParent.appendChild(studyPdfViewerShell);
        }
      }
      if (studyPdfExpandBtn) studyPdfExpandBtn.textContent = "Expand";
    }
  }

  function renderStudyPdfWithPdfJs(entry) {
    if (!window.pdfjsLib || !studyPdfCanvas || !studyPdfCanvasWrap) return false;
    try {
      if (studyPdfJsRenderTask?.cancel) studyPdfJsRenderTask.cancel();
      studyPdfCanvasWrap.hidden = false;
      if (studyPdfIframe) studyPdfIframe.hidden = true;
      if (studyPdfEmbed) studyPdfEmbed.hidden = true;
      if (studyPdfFallback) studyPdfFallback.hidden = true;
      const loadingTask = window.pdfjsLib.getDocument(entry.url);
      loadingTask.promise
        .then((pdf) => {
          entry.page = Math.max(1, Math.min(pdf.numPages, Number(entry.page) || 1));
          if (studyPdfPageInput) {
            studyPdfPageInput.value = String(entry.page);
            studyPdfPageInput.max = String(pdf.numPages);
          }
          return pdf.getPage(entry.page);
        })
        .then((page) => {
          const scale = Math.max(0.5, Math.min(2.5, (Number(entry.zoom) || 100) / 100));
          const viewport = page.getViewport({ scale });
          const ctx = studyPdfCanvas.getContext("2d");
          studyPdfCanvas.width = Math.floor(viewport.width);
          studyPdfCanvas.height = Math.floor(viewport.height);
          studyPdfJsRenderTask = page.render({ canvasContext: ctx, viewport });
        })
        .catch(() => {
          if (studyPdfCanvasWrap) studyPdfCanvasWrap.hidden = true;
          if (studyPdfFallback) studyPdfFallback.hidden = false;
        });
      return true;
    } catch (_) {
      return false;
    }
  }

  function attachStudyPdfFrameErrorHandlers(el, isIframe) {
    if (!el) return;
    el.addEventListener("error", () => {
      const active = getActiveStudyPdf();
      if (!active) return;
      if (isIframe) {
        if (!renderStudyPdfWithPdfJs(active)) {
          studyPdfUseEmbedFallback = true;
          updateStudyPdfViewerFrame(true);
        }
      } else {
        if (studyPdfIframe) studyPdfIframe.hidden = true;
        if (studyPdfEmbed) studyPdfEmbed.hidden = true;
        if (studyPdfFallback) studyPdfFallback.hidden = false;
      }
    });
  }

  function replaceStudyPdfFrameNode(el, viewerSrc, isIframe) {
    if (!el || !el.parentNode) return el;
    const next = el.cloneNode(false);
    next.setAttribute("src", viewerSrc);
    next.hidden = false;
    attachStudyPdfFrameErrorHandlers(next, isIframe);
    el.replaceWith(next);
    return next;
  }

  function updateStudyPdfViewerFrame(forceReload = false) {
    const active = getActiveStudyPdf();
    if (!studyPdfViewerShell) return;
    if (!active) {
      if (studyPdfExpanded) setStudyPdfExpanded(false);
      studyPdfViewerShell.hidden = true;
      if (studyPdfIframe) studyPdfIframe.removeAttribute("src");
      if (studyPdfEmbed) studyPdfEmbed.removeAttribute("src");
      if (studyPdfOpenTabLink) studyPdfOpenTabLink.removeAttribute("href");
      return;
    }
    studyPdfViewerShell.hidden = false;
    if (studyPdfActiveName) {
      studyPdfActiveName.textContent = active.name;
      studyPdfActiveName.title = active.name;
    }
    if (studyPdfPageInput) {
      studyPdfPageInput.value = String(active.page);
      studyPdfPageInput.removeAttribute("max");
    }
    if (studyPdfZoomLabel) studyPdfZoomLabel.textContent = `${active.zoom}%`;
    if (studyPdfOpenTabLink) studyPdfOpenTabLink.href = active.url;

    const viewerSrc = `${active.url}#navpanes=0&page=${active.page}&zoom=${active.zoom}`;
    const pdfDisabled = navigator.pdfViewerEnabled === false;

    if (pdfDisabled) {
      if (renderStudyPdfWithPdfJs(active)) return;
      if (studyPdfIframe) studyPdfIframe.hidden = true;
      if (studyPdfEmbed) studyPdfEmbed.hidden = true;
      if (studyPdfCanvasWrap) studyPdfCanvasWrap.hidden = true;
      if (studyPdfFallback) studyPdfFallback.hidden = false;
      return;
    }

    if (studyPdfFallback) studyPdfFallback.hidden = true;
    if (studyPdfCanvasWrap) studyPdfCanvasWrap.hidden = true;

    if (studyPdfUseEmbedFallback) {
      if (studyPdfIframe) {
        studyPdfIframe.hidden = true;
        studyPdfIframe.removeAttribute("src");
      }
      if (studyPdfEmbed) {
        const prevSrc = studyPdfEmbed.getAttribute("src") || "";
        if (forceReload && prevSrc !== viewerSrc) {
          studyPdfEmbed = replaceStudyPdfFrameNode(studyPdfEmbed, viewerSrc, false);
        } else {
          studyPdfEmbed.hidden = false;
          if (prevSrc !== viewerSrc) studyPdfEmbed.setAttribute("src", viewerSrc);
        }
      }
    } else {
      if (studyPdfEmbed) {
        studyPdfEmbed.hidden = true;
        studyPdfEmbed.removeAttribute("src");
      }
      if (studyPdfIframe) {
        const prevSrc = studyPdfIframe.getAttribute("src") || "";
        if (forceReload && prevSrc !== viewerSrc) {
          studyPdfIframe = replaceStudyPdfFrameNode(studyPdfIframe, viewerSrc, true);
        } else {
          studyPdfIframe.hidden = false;
          if (prevSrc !== viewerSrc) studyPdfIframe.setAttribute("src", viewerSrc);
        }
      }
    }
  }

  function renderStudyPdfLibrary(forceReloadFrame = false) {
    if (!studyPdfList || !studyPdfEmpty) return;
    const hasItems = studyPdfItems.length > 0;
    studyPdfList.hidden = !hasItems;
    studyPdfEmpty.hidden = hasItems;
    studyPdfList.innerHTML = studyPdfItems
      .map((item) => {
        const isActive = item.id === studyActivePdfId;
        return `
          <li class="study-pdf-list-item${isActive ? " is-active" : ""}" data-study-pdf-id="${escapeHtml(item.id)}">
            <button type="button" class="study-pdf-select-btn" data-study-pdf-action="select" title="${escapeHtml(item.name)}">
              <span class="study-pdf-dot" aria-hidden="true"></span>
              <span class="study-pdf-file-name">${escapeHtml(item.name)}</span>
              <span class="study-pdf-file-size">${escapeHtml(formatStudyPdfBytes(item.size))}</span>
            </button>
            <button type="button" class="study-pdf-remove-btn" data-study-pdf-action="remove" aria-label="Remove ${escapeHtml(item.name)}" title="Remove">&times;</button>
          </li>
        `;
      })
      .join("");
    updateStudyPdfViewerFrame(forceReloadFrame);
  }

  function handleStudyPdfFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    let addedCount = 0;
    let rejectedCount = 0;
    files.forEach((file) => {
      const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(String(file.name || ""));
      if (!isPdf) {
        rejectedCount += 1;
        return;
      }
      const url = URL.createObjectURL(file);
      const id = `pdf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      studyPdfItems.unshift({
        id,
        name: String(file.name || "document.pdf"),
        size: Number(file.size) || 0,
        url,
        page: 1,
        zoom: 100,
      });
      studyActivePdfId = id;
      studyPdfUseEmbedFallback = false;
      addedCount += 1;
    });
    if (rejectedCount > 0 && addedCount === 0) {
      showStudyPdfFeedback("Please upload a valid .pdf file.");
      return;
    }
    if (rejectedCount > 0) {
      showStudyPdfFeedback(`Added ${addedCount} PDF${addedCount === 1 ? "" : "s"} (skipped ${rejectedCount} non-PDF file${rejectedCount === 1 ? "" : "s"}).`);
    } else {
      showStudyPdfFeedback("");
    }
    renderStudyPdfLibrary(true);
  }

  window.addEventListener("beforeunload", revokeAllStudyPdfUrls);

  function getStudyEventsStorageKey(roomCode = getStudyActiveRoomCode()) {
    return `jamming_room_events_v1:${roomCode || "local"}`;
  }

  function sortStudyEventsList(list) {
    return [...(Array.isArray(list) ? list : [])]
      .filter((ev) => ev && typeof ev.id === "string" && typeof ev.title === "string" && /^\d{4}-\d{2}-\d{2}$/.test(ev.date || ""))
      .map((ev) => ({
        id: String(ev.id),
        title: String(ev.title).trim().slice(0, 100),
        date: String(ev.date),
        time: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(ev.time || "")) ? String(ev.time) : "",
        createdBy: String(ev.createdBy || ""),
        createdByName: String(ev.createdByName || "Jammer"),
        createdAt: Number(ev.createdAt) || Date.now(),
      }))
      .sort((a, b) => {
        const ka = `${a.date}T${a.time || "23:59"}`;
        const kb = `${b.date}T${b.time || "23:59"}`;
        return ka.localeCompare(kb) || (a.createdAt - b.createdAt);
      });
  }

  function saveStudyRoomEventsLocal(roomCode = getStudyActiveRoomCode()) {
    try {
      localStorage.setItem(getStudyEventsStorageKey(roomCode), JSON.stringify(studyRoomEvents));
    } catch (_) {}
  }

  function loadStudyRoomEventsLocal(roomCode = getStudyActiveRoomCode()) {
    const key = getStudyEventsStorageKey(roomCode);
    studyRoomEventsRoomKey = key;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          studyRoomEvents = sortStudyEventsList(parsed);
          return;
        }
      }
    } catch (_) {}
    studyRoomEvents = [];
  }

  async function fetchStudyRoomEventsFromServer(roomCode = getStudyActiveRoomCode()) {
    if (!roomCode) return;
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/events`, {
        credentials: "same-origin",
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ok && Array.isArray(data.events) && getStudyActiveRoomCode() === roomCode) {
        studyRoomEvents = sortStudyEventsList(data.events);
        saveStudyRoomEventsLocal(roomCode);
        renderStudyEvents();
      }
    } catch (_) {}
  }

  window.__jammingStudyEvents = {
    syncFromRoom: (roomCode, events) => {
      if (!roomCode) return;
      studyRoomEventsRoomKey = getStudyEventsStorageKey(roomCode);
      studyRoomEvents = sortStudyEventsList(events);
      saveStudyRoomEventsLocal(roomCode);
      renderStudyEvents();
    },
  };

  function getStudyEventRelativeMeta(dateStr, timeStr) {
    const parts = String(dateStr || "").split("-").map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
      return { isPast: false, label: "", cls: "" };
    }
    const now = new Date();
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const eventMidnight = new Date(parts[0], parts[1] - 1, parts[2]).getTime();
    const diffDays = Math.round((eventMidnight - todayMidnight) / 86400000);
    let isPast = diffDays < 0;
    if (diffDays === 0 && timeStr) {
      const [hh, mm] = timeStr.split(":").map(Number);
      const evtTime = new Date(parts[0], parts[1] - 1, parts[2], hh, mm).getTime();
      if (evtTime < now.getTime()) isPast = true;
    }
    if (diffDays === 0) return { isPast, label: "Today", cls: isPast ? "is-past" : "is-today" };
    if (diffDays === 1) return { isPast: false, label: "Tomorrow", cls: "is-tomorrow" };
    if (diffDays > 1) return { isPast: false, label: `In ${diffDays} days`, cls: "" };
    if (diffDays === -1) return { isPast: true, label: "Yesterday", cls: "is-past" };
    return { isPast: true, label: `${Math.abs(diffDays)} days ago`, cls: "is-past" };
  }

  function formatStudyEventDateTime(dateStr, timeStr) {
    const parts = String(dateStr || "").split("-").map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    const dateLabel = d.toLocaleDateString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
    });
    if (!timeStr) return dateLabel;
    const [hh, mm] = timeStr.split(":").map(Number);
    const dt = new Date(parts[0], parts[1] - 1, parts[2], hh, mm);
    const timeLabel = dt.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hour12: !appSettings?.use24hClock,
    });
    return `${dateLabel} · ${timeLabel}`;
  }

  function saveStudyData() {
    try {
      studyData.dateKey = studyActiveDateKey || getLocalStudyDateKey();
      localStorage.setItem(studyLoadedKey || getStudyStorageKey(studyData.dateKey), JSON.stringify(studyData));
    } catch (_) {}
  }

  function getCurrentUnflushedSec() {
    if (!studyIsStudying || !studySessionStartedAt) return studySessionAccumulatedSec;
    return studySessionAccumulatedSec + Math.max(0, Math.floor((Date.now() - studySessionStartedAt) / 1000));
  }

  function getCurrentSessionElapsedSec() {
    return studySessionSavedInActiveRun + getCurrentUnflushedSec();
  }

  function getTotalDailyStudySeconds() {
    const base = studyData.subjects.reduce((sum, s) => sum + clampDailyStudySeconds(s.seconds), 0);
    return clampDailyStudySeconds(base + getCurrentUnflushedSec());
  }

  function flushActiveStudyDeltaToSubject() {
    const subj = getActiveStudySubject();
    const delta = getCurrentUnflushedSec();
    if (subj && delta > 0) {
      subj.seconds = clampDailyStudySeconds((Number(subj.seconds) || 0) + delta);
      studySessionSavedInActiveRun += delta;
      saveStudyData();
    }
    studySessionAccumulatedSec = 0;
    studySessionStartedAt = null;
    return delta;
  }

  function checkStudyMidnightRollover() {
    const todayKey = getLocalStudyDateKey();
    const prevKey = studyActiveDateKey || todayKey;
    if (todayKey === prevKey) return false;

    // Step A: Save yesterday's final pre-midnight total under the previous dateKey
    const prevTotal = clampDailyStudySeconds(getTotalDailyStudySeconds());
    if (prevTotal > 0) {
      const subj = getActiveStudySubject();
      const delta = getCurrentUnflushedSec();
      if (subj && delta > 0) {
        subj.seconds = clampDailyStudySeconds((Number(subj.seconds) || 0) + delta);
      }
      try {
        localStorage.setItem(
          getStudyStorageKey(prevKey),
          JSON.stringify({ ...studyData, dateKey: prevKey })
        );
      } catch (_) {}
      if (currentUser?.userId) {
        syncStudyLogToServer(prevTotal, true, prevKey);
      } else {
        pendingStudyRolloverSync = { dateKey: prevKey, seconds: prevTotal };
      }
    }

    // Step B: Reset Study Card & Study Focus Card cleanly for the new day (keep subjects list)
    studyActiveDateKey = todayKey;
    studyLoadedKey = getStudyStorageKey(todayKey);
    studyData.dateKey = todayKey;
    studyData.subjects = studyData.subjects.map((s) => ({ ...s, seconds: 0 }));
    studyData.sessions = [];
    studySessionAccumulatedSec = 0;
    studySessionSavedInActiveRun = 0;
    studyLastLogSyncAt = 0;

    if (studyIsStudying && studyActiveSubjectId) {
      studySessionStartedAt = Date.now();
      studySessionWallStartedAt = studySessionStartedAt;
    } else {
      studySessionStartedAt = null;
      studySessionWallStartedAt = null;
    }

    saveStudyData();

    if (studyDateLabel) studyDateLabel.textContent = formatStudyDateLabel();
    if (studyDailyTotalEl) studyDailyTotalEl.textContent = "00:00:00";
    if (studyFocusSubjectTime) studyFocusSubjectTime.textContent = "00:00:00";
    if (studyFocusSessionTime) {
      studyFocusSessionTime.textContent = studyPrimaryTimer === "daily" ? "00:00:00" : "0:00:00";
    }
    if (studyFocusSelfDaily) studyFocusSelfDaily.textContent = "00:00:00";

    if (hubReportsSelectedDate === prevKey) {
      hubReportsSelectedDate = todayKey;
      const now = new Date();
      hubReportsViewMonth = { year: now.getFullYear(), month: now.getMonth() };
    }

    renderStudySubjects();
    renderStudyInsights();
    renderStudyTimeline();
    if (studyFocusView && !studyFocusView.hidden) {
      renderStudyGroupGrid();
    }

    emitStudyTimerEvent(studyIsStudying ? "study-timer-start" : "study-timer-pause", {
      isStudying: studyIsStudying,
      totalDailySeconds: 0,
      dateKey: todayKey,
    });

    if (hubActiveLeftDrawer === "reports") {
      fetchHubStudyReports();
      renderHubReportsUI();
    }
    return true;
  }

  const STUDY_LAMP_SVG =
    '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"></path><path d="M10 22h4"></path><path d="M12 2a7 7 0 0 0-4 12.7c.7.6 1 1.3 1 2.3h6c0-1 .3-1.7 1-2.3A7 7 0 0 0 12 2z"></path></svg>';
  const STUDY_IDLE_SVG =
    '<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>';
  const STUDY_MIC_BADGE_SVG =
    '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="22"></line></svg>';
  const STUDY_AUDIO_PLATFORMS = new Set([
    "spotify",
    "apple-music",
    "soundcloud",
    "jiosaavn",
    "gaana",
    "amazon-music",
    "tidal",
    "bandcamp",
    "youtube-music",
  ]);

  function getStudyActivityVerb(platformKey) {
    return STUDY_AUDIO_PLATFORMS.has(String(platformKey || "").toLowerCase())
      ? "Listening on"
      : "Watching on";
  }

  function getStudyPlatformBadgeSvg(platformKey, size = 12) {
    const k = String(platformKey || "").toLowerCase();
    const s = Math.max(10, Math.min(24, Number(size) || 12));
    if (k === "youtube") {
      return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><rect x="1" y="4" width="22" height="16" rx="5" fill="#ff0033"></rect><polygon points="10,8.5 16.5,12 10,15.5" fill="#ffffff"></polygon></svg>`;
    }
    if (k === "youtube-music") {
      return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#ff0033"></circle><circle cx="12" cy="12" r="6.5" fill="none" stroke="#ffffff" stroke-width="1.4"></circle><polygon points="10.2,9 15.6,12 10.2,15" fill="#ffffff"></polygon></svg>`;
    }
    if (k === "spotify") {
      return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#1db954"></circle><path d="M6.8 9.2c3.8-1 7.6-.7 10.8 1.1" fill="none" stroke="#0c1022" stroke-width="2" stroke-linecap="round"></path><path d="M7.6 12.6c3.1-.8 6.2-.5 8.8.9" fill="none" stroke="#0c1022" stroke-width="1.8" stroke-linecap="round"></path><path d="M8.5 15.8c2.4-.5 4.7-.3 6.8.7" fill="none" stroke="#0c1022" stroke-width="1.6" stroke-linecap="round"></path></svg>`;
    }
    if (k === "soundcloud") {
      return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><path d="M10.5 17H18a3.2 3.2 0 0 0 .3-6.4A4.5 4.5 0 0 0 9.6 9v8h.9z" fill="#ff5500"></path><rect x="6.5" y="10.5" width="1.6" height="6.5" rx="0.8" fill="#ff5500"></rect><rect x="3.5" y="12.2" width="1.6" height="4.8" rx="0.8" fill="#ff5500"></rect></svg>`;
    }
    if (k === "twitch") {
      return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><path d="M4 2h17v11.5l-4.5 4.5h-4L9 21.5V18H4V2z" fill="#9146ff"></path><path d="M6.5 4.2v10.5H10v2.6l2.6-2.6h3.4l2.8-2.8V4.2H6.5z" fill="#ffffff"></path><rect x="11" y="6.8" width="1.8" height="4.6" fill="#9146ff"></rect><rect x="14.8" y="6.8" width="1.8" height="4.6" fill="#9146ff"></rect></svg>`;
    }
    if (k === "netflix") {
      return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5" fill="#141414"></rect><path d="M7.5 18.5V5.5h3l3.2 7.8V5.5h2.8v13h-2.9l-3.3-7.9v7.9H7.5z" fill="#e50914"></path></svg>`;
    }
    if (k === "instagram") {
      const gid = `igStud_${Math.random().toString(36).slice(2, 7)}`;
      return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><defs><linearGradient id="${gid}" x1="0%" y1="100%" x2="100%" y2="0%"><stop offset="0%" stop-color="#f58529"></stop><stop offset="50%" stop-color="#dd2a7b"></stop><stop offset="100%" stop-color="#8134af"></stop></linearGradient></defs><rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="url(#${gid})"></rect><circle cx="12" cy="12" r="4.2" fill="none" stroke="#ffffff" stroke-width="1.9"></circle><circle cx="17.2" cy="6.8" r="1.3" fill="#ffffff"></circle></svg>`;
    }
    if (k === "apple-music") {
      return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5" fill="#fa243c"></rect><path d="M16 6.8l-6.2 1.4v7.1a2.3 2.3 0 1 1-1.5-2.1V7.2l9.2-2.1v8.7a2.3 2.3 0 1 1-1.5-2.1V6.8z" fill="#ffffff"></path></svg>`;
    }
    if (k === "vimeo") {
      return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#1ab7ea"></circle><path d="M17.3 9.2c-.3 3.4-2.5 7.4-5.2 7.4-1.3 0-2.1-1.2-2.6-2.9l-.9-3.1c-.3-1.1-.7-1.4-1.1-1.4-.2 0-.6.3-.9.6L6 9c.9-.8 2.1-1.9 3-2 1.3-.1 2 .7 2.4 2.5.4 1.9.7 3 .9 3 .4 0 1.4-1.6 1.5-2.8 0-.9-.5-1.2-1.4-.8.5-1.7 1.6-2.6 3.1-2.5 1.2 0 1.9.9 1.8 2.8z" fill="#ffffff"></path></svg>`;
    }
    return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#6366f1"></circle><polygon points="10,7.8 17,12 10,16.2" fill="#ffffff"></polygon></svg>`;
  }

  function sanitizeLocalStudyActivity(raw) {
    if (!raw || typeof raw !== "object" || raw.isPlaying === false) return null;
    const platform = String(raw.platform || raw.app || "").trim().slice(0, 32);
    const title = String(raw.title || "").trim().slice(0, 120);
    if (!platform && !title) return null;
    const platformKey = String(raw.platformKey || platform || "media")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "media";
    return {
      platform: platform || "Media",
      platformKey,
      title: title || "Playing media",
      isPlaying: true,
    };
  }

  function updateStudySelfActivityBadge() {
    if (!studySelfLampBadge || !studySelfAvatarWrap) return;
    if (studyLocalActivity && studyLocalActivity.isPlaying) {
      const verb = getStudyActivityVerb(studyLocalActivity.platformKey);
      studySelfLampBadge.classList.add("is-platform");
      studySelfLampBadge.innerHTML = getStudyPlatformBadgeSvg(studyLocalActivity.platformKey, 13);
      studySelfLampBadge.setAttribute("aria-hidden", "false");
      studySelfLampBadge.setAttribute("role", "button");
      studySelfLampBadge.setAttribute("tabindex", "0");
      studySelfLampBadge.setAttribute(
        "aria-label",
        `${verb} ${studyLocalActivity.platform}: ${studyLocalActivity.title}`
      );
      studySelfAvatarWrap.dataset.studyActivity = "1";
    } else {
      studySelfLampBadge.classList.remove("is-platform");
      studySelfLampBadge.innerHTML = STUDY_LAMP_SVG;
      studySelfLampBadge.setAttribute("aria-hidden", "true");
      studySelfLampBadge.removeAttribute("role");
      studySelfLampBadge.removeAttribute("tabindex");
      studySelfLampBadge.removeAttribute("aria-label");
      delete studySelfAvatarWrap.dataset.studyActivity;
      if (
        studyActivityTooltipAnchor &&
        (studyActivityTooltipAnchor === studySelfAvatarWrap ||
          studyActivityTooltipAnchor === studySelfLampBadge)
      ) {
        hideStudyActivityTooltip();
      }
    }
  }

  function ensureStudyActivityTooltipEl() {
    if (studyActivityTooltipEl && document.body.contains(studyActivityTooltipEl)) {
      return studyActivityTooltipEl;
    }
    const el = document.createElement("div");
    el.id = "study-activity-tooltip";
    el.className = "study-activity-tooltip";
    el.setAttribute("role", "tooltip");
    el.hidden = true;
    document.body.appendChild(el);
    studyActivityTooltipEl = el;
    return el;
  }

  function resolveStudyActivityForElement(el) {
    if (!el) return null;
    if (el.closest("#study-self-avatar-wrap")) {
      return studyLocalActivity && studyLocalActivity.isPlaying ? studyLocalActivity : null;
    }
    const tile = el.closest(".study-desk-tile");
    if (!tile) return null;
    if (tile.classList.contains("is-self")) {
      return studyLocalActivity && studyLocalActivity.isPlaying ? studyLocalActivity : null;
    }
    const uid = tile.dataset.studyMember || "";
    const act = uid ? studyRemoteStates.get(uid)?.currentActivity : null;
    return act && act.isPlaying ? act : null;
  }

  function positionStudyActivityTooltip(anchorEl) {
    const el = studyActivityTooltipEl;
    if (!el || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const tipW = el.offsetWidth || 220;
    const tipH = el.offsetHeight || 58;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.left + rect.width / 2 - tipW / 2;
    left = Math.max(12, Math.min(vw - tipW - 12, left));
    let top = rect.top - tipH - 10;
    if (top < 12) {
      top = Math.min(vh - tipH - 12, rect.bottom + 10);
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  function showStudyActivityTooltip(anchorEl, { pinned = false } = {}) {
    const act = resolveStudyActivityForElement(anchorEl);
    if (!act) {
      hideStudyActivityTooltip();
      return;
    }
    const el = ensureStudyActivityTooltipEl();
    const verb = getStudyActivityVerb(act.platformKey);
    el.innerHTML = `
      <span class="study-activity-tooltip-icon" aria-hidden="true">${getStudyPlatformBadgeSvg(act.platformKey, 18)}</span>
      <span class="study-activity-tooltip-body">
        <span class="study-activity-tooltip-meta">${escapeHtml(`${verb} ${act.platform}`)}</span>
        <span class="study-activity-tooltip-title">${escapeHtml(act.title)}</span>
      </span>
    `;
    studyActivityTooltipAnchor = anchorEl;
    studyActivityTooltipPinned = pinned;
    el.hidden = false;
    positionStudyActivityTooltip(anchorEl);
    requestAnimationFrame(() => {
      if (studyActivityTooltipAnchor === anchorEl && !el.hidden) {
        positionStudyActivityTooltip(anchorEl);
        el.classList.add("is-visible");
      }
    });
  }

  function hideStudyActivityTooltip() {
    studyActivityTooltipPinned = false;
    studyActivityTooltipAnchor = null;
    if (!studyActivityTooltipEl) return;
    studyActivityTooltipEl.classList.remove("is-visible");
    studyActivityTooltipEl.hidden = true;
  }

  function getStudyActiveRoomCode() {
    return window.__jammingRoomHub?.getActiveRoomCode?.() || activeRoomCode || "";
  }

  function emitStudyMediaState() {
    const roomId = getStudyActiveRoomCode();
    if (!roomId || !currentUser?.userId) return;
    socket.emit("study-media-state", {
      roomId,
      camOn: studyCamOn,
      micOn: studyMicOn,
    });
  }

  function getStudyRoomPeerMembers() {
    const myId = currentUser?.userId || "";
    const members = Array.isArray(currentRoomState?.participants)
      ? currentRoomState.participants
      : [];
    return members.filter((m) => m?.userId && m.userId !== myId);
  }

  function closeStudyPeer(remoteUserId) {
    const entry = studyPeers.get(remoteUserId);
    if (entry) {
      try {
        entry.pc.onicecandidate = null;
        entry.pc.ontrack = null;
        entry.pc.onnegotiationneeded = null;
        entry.pc.close();
      } catch (_) {}
      studyPeers.delete(remoteUserId);
    }
    studyRemoteStreams.delete(remoteUserId);
  }

  function closeAllStudyPeers() {
    Array.from(studyPeers.keys()).forEach((uid) => closeStudyPeer(uid));
    studyRemoteStreams.clear();
  }

  function applyLocalTracksToStudyPeer(pc) {
    const senders = pc.getSenders();
    const videoTrack = studyCamOn ? studyLocalCamStream?.getVideoTracks?.()[0] || null : null;
    const audioTrack = studyMicOn ? studyLocalMicStream?.getAudioTracks?.()[0] || null : null;

    const videoSender = senders.find((s) => s.track?.kind === "video");
    if (videoTrack) {
      if (videoSender) {
        if (videoSender.track !== videoTrack) videoSender.replaceTrack(videoTrack).catch(() => {});
      } else {
        pc.addTrack(videoTrack, studyLocalCamStream);
      }
    } else if (videoSender) {
      try {
        pc.removeTrack(videoSender);
      } catch (_) {}
    }

    const audioSender = senders.find((s) => s.track?.kind === "audio");
    if (audioTrack) {
      if (audioSender) {
        if (audioSender.track !== audioTrack) audioSender.replaceTrack(audioTrack).catch(() => {});
      } else {
        pc.addTrack(audioTrack, studyLocalMicStream);
      }
    } else if (audioSender) {
      try {
        pc.removeTrack(audioSender);
      } catch (_) {}
    }
  }

  function ensureStudyPeer(remoteUserId, remoteSocketId = "") {
    const existing = studyPeers.get(remoteUserId);
    if (existing) {
      if (remoteSocketId) existing.socketId = remoteSocketId;
      return existing;
    }
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const peer = {
      pc,
      socketId: remoteSocketId || "",
      makingOffer: false,
      ignoreOffer: false,
      pendingCandidates: [],
    };
    studyPeers.set(remoteUserId, peer);

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const roomCode = getStudyActiveRoomCode();
      if (!roomCode) return;
      socket.emit("study-rtc-ice", {
        roomCode,
        toUserId: remoteUserId,
        toSocketId: peer.socketId || undefined,
        candidate: event.candidate,
      });
    };

    pc.ontrack = (event) => {
      let remoteStream = studyRemoteStreams.get(remoteUserId);
      if (!remoteStream) {
        remoteStream = new MediaStream();
        studyRemoteStreams.set(remoteUserId, remoteStream);
      }
      if (event.track) {
        const exists = remoteStream.getTracks().some((t) => t.id === event.track.id);
        if (!exists) remoteStream.addTrack(event.track);
        event.track.onended = () => {
          remoteStream.removeTrack(event.track);
          if (studyFocusView && !studyFocusView.hidden) {
            renderStudyGroupGrid();
          }
        };
      }
      if (studyFocusView && !studyFocusView.hidden) {
        renderStudyGroupGrid();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        if (studyPeers.get(remoteUserId)?.pc === pc) {
          closeStudyPeer(remoteUserId);
          if (studyFocusView && !studyFocusView.hidden) renderStudyGroupGrid();
        }
      }
    };

    return peer;
  }

  async function sendStudyOfferToPeer(remoteUserId, remoteSocketId = "") {
    const roomCode = getStudyActiveRoomCode();
    if (!roomCode || !remoteUserId) return;
    const peer = ensureStudyPeer(remoteUserId, remoteSocketId);
    applyLocalTracksToStudyPeer(peer.pc);
    try {
      peer.makingOffer = true;
      const offer = await peer.pc.createOffer();
      if (peer.pc.signalingState !== "stable") return;
      await peer.pc.setLocalDescription(offer);
      socket.emit("study-rtc-offer", {
        roomCode,
        toUserId: remoteUserId,
        toSocketId: peer.socketId || undefined,
        offer: peer.pc.localDescription,
      });
    } catch (_) {
    } finally {
      peer.makingOffer = false;
    }
  }

  function syncStudyOutgoingTracksToPeers() {
    if (!studyCamOn && !studyMicOn) return;
    getStudyRoomPeerMembers().forEach((member) => {
      sendStudyOfferToPeer(String(member.userId));
    });
  }

  function stopStudyMedia({ stopCam = true, stopMic = true, emitStop = true } = {}) {
    let changed = false;
    const hadPeers = studyPeers.size > 0;
    if (stopCam) {
      if (studyLocalCamStream) {
        studyLocalCamStream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch (_) {}
        });
        studyLocalCamStream = null;
        changed = true;
      }
      if (studyCamOn) changed = true;
      studyCamOn = false;
      const selfUid = currentUser?.userId || "";
      if (selfUid) {
        const cached = studyTileMediaEls.get(selfUid);
        if (cached?.video) cached.video.srcObject = null;
      }
    }
    if (stopMic) {
      if (studyLocalMicStream) {
        studyLocalMicStream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch (_) {}
        });
        studyLocalMicStream = null;
        changed = true;
      }
      if (studyMicOn) changed = true;
      studyMicOn = false;
    }

    if (!studyCamOn && !studyMicOn) {
      closeAllStudyPeers();
      if (emitStop && (changed || hadPeers)) {
        const roomCode = getStudyActiveRoomCode();
        if (roomCode) socket.emit("study-rtc-stop", { roomCode });
      }
    } else if (changed) {
      syncStudyOutgoingTracksToPeers();
    }

    syncStudyMoreMenuUI();
    if (changed) emitStudyMediaState();
    if (changed && studyFocusView && !studyFocusView.hidden) {
      renderStudyGroupGrid();
    }
  }

  async function toggleStudyCamera() {
    if (studyCamOn) {
      stopStudyMedia({ stopCam: true, stopMic: true, emitStop: true });
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showGlobalToast?.("Camera is not available in this browser.", 3000);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      studyLocalCamStream = stream;
      studyCamOn = true;
      const vTrack = stream.getVideoTracks()[0];
      if (vTrack) {
        vTrack.onended = () => {
          if (studyCamOn) stopStudyMedia({ stopCam: true, stopMic: true, emitStop: true });
        };
      }
      syncStudyMoreMenuUI();
      emitStudyMediaState();
      renderStudyGroupGrid();
      syncStudyOutgoingTracksToPeers();
    } catch (_) {
      showGlobalToast?.("Camera permission denied or unavailable.", 3000);
    }
  }

  async function toggleStudyMic() {
    if (studyMicOn) {
      if (!studyCamOn) {
        stopStudyMedia({ stopCam: false, stopMic: true, emitStop: true });
      } else {
        studyLocalMicStream?.getAudioTracks?.().forEach((t) => {
          t.enabled = false;
        });
        studyMicOn = false;
        syncStudyMoreMenuUI();
        emitStudyMediaState();
        renderStudyGroupGrid();
        syncStudyOutgoingTracksToPeers();
      }
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showGlobalToast?.("Microphone is not available in this browser.", 3000);
      return;
    }
    try {
      const existingTrack = studyLocalMicStream?.getAudioTracks?.()[0];
      if (existingTrack && existingTrack.readyState === "live") {
        existingTrack.enabled = true;
      } else {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        studyLocalMicStream = stream;
        const aTrack = stream.getAudioTracks()[0];
        if (aTrack) {
          aTrack.onended = () => {
            if (studyMicOn) {
              stopStudyMedia({ stopCam: false, stopMic: true, emitStop: !studyCamOn });
            }
          };
        }
      }
      studyMicOn = true;
      syncStudyMoreMenuUI();
      emitStudyMediaState();
      renderStudyGroupGrid();
      syncStudyOutgoingTracksToPeers();
    } catch (_) {
      showGlobalToast?.("Microphone permission denied or unavailable.", 3000);
    }
  }

  function syncStudyTileMediaElements() {
    if (!studyGroupGrid) return;
    studyGroupGrid.querySelectorAll(".study-desk-tile").forEach((tile) => {
      const uid = tile.dataset.studyMember || "";
      if (!uid) return;
      const isSelf = tile.classList.contains("is-self");
      const stream = isSelf ? studyLocalCamStream : studyRemoteStreams.get(uid) || null;
      const state = isSelf
        ? { camOn: studyCamOn, micOn: studyMicOn }
        : studyRemoteStates.get(uid) || { camOn: false, micOn: false };

      const liveVideoTracks = stream?.getVideoTracks?.().filter((t) => t.readyState === "live") || [];
      const liveAudioTracks = stream?.getAudioTracks?.().filter((t) => t.readyState === "live") || [];
      const showVideo = Boolean(state.camOn && liveVideoTracks.length > 0);

      let cached = studyTileMediaEls.get(uid);
      if (!cached) {
        cached = { video: null, audio: null };
        studyTileMediaEls.set(uid, cached);
      }

      if (showVideo) {
        if (!cached.video) {
          const v = document.createElement("video");
          v.className = "study-desk-video";
          v.autoplay = true;
          v.playsInline = true;
          v.muted = true;
          cached.video = v;
        }
        cached.video.classList.toggle("is-local-webcam", isSelf);
        if (isSelf) {
          if (cached.video.srcObject !== studyLocalCamStream) {
            cached.video.srcObject = studyLocalCamStream;
          }
        } else {
          const videoOnlyStream =
            cached.video._srcTrackId === liveVideoTracks[0].id
              ? cached.video.srcObject
              : new MediaStream([liveVideoTracks[0]]);
          if (cached.video.srcObject !== videoOnlyStream) {
            cached.video.srcObject = videoOnlyStream;
            cached.video._srcTrackId = liveVideoTracks[0].id;
          }
        }
        if (cached.video.parentNode !== tile) tile.prepend(cached.video);
        cached.video.play?.().catch(() => {});
        tile.classList.add("has-video");
      } else {
        tile.classList.remove("has-video");
        if (cached.video?.parentNode === tile) cached.video.remove();
        if (cached.video && !isSelf) {
          cached.video.srcObject = null;
          cached.video._srcTrackId = "";
        }
      }

      if (!isSelf && state.micOn && liveAudioTracks.length > 0) {
        if (!cached.audio) {
          const a = document.createElement("audio");
          a.className = "study-desk-audio";
          a.autoplay = true;
          a.playsInline = true;
          cached.audio = a;
        }
        if (cached.audio._srcTrackId !== liveAudioTracks[0].id) {
          cached.audio.srcObject = new MediaStream([liveAudioTracks[0]]);
          cached.audio._srcTrackId = liveAudioTracks[0].id;
        }
        if (cached.audio.parentNode !== tile) tile.appendChild(cached.audio);
        cached.audio.play?.().catch(() => {});
      } else if (cached.audio) {
        if (cached.audio.parentNode === tile) cached.audio.remove();
        cached.audio.srcObject = null;
        cached.audio._srcTrackId = "";
      }
    });
  }

  function getActiveStudySubject() {
    return studyData.subjects.find((s) => s.id === studyActiveSubjectId) || null;
  }

  function emitStudyTimerEvent(eventName, overrides = {}) {
    const roomId = getStudyActiveRoomCode();
    if (!roomId || !currentUser?.userId) return;
    const subj = getActiveStudySubject();
    const isStudyingNow = overrides.isStudying !== undefined ? Boolean(overrides.isStudying) : studyIsStudying;
    socket.emit(eventName, {
      roomId,
      userId: currentUser.userId,
      dateKey: overrides.dateKey || studyActiveDateKey || getLocalStudyDateKey(),
      subject: overrides.subject !== undefined ? overrides.subject : subj?.name || "",
      isStudying: isStudyingNow,
      totalDailySeconds:
        overrides.totalDailySeconds !== undefined
          ? clampDailyStudySeconds(overrides.totalDailySeconds)
          : getTotalDailyStudySeconds(),
      sessionStartedAt: isStudyingNow ? studySessionStartedAt || Date.now() : null,
      camOn: studyCamOn,
      micOn: studyMicOn,
      currentActivity: studyLocalActivity,
    });
  }

  function normalizeRemoteStudyState(entry) {
    if (!entry || !entry.userId) return null;
    const isStudying = Boolean(entry.isStudying);
    const rawStarted = Number(entry.sessionStartedAt);
    return {
      ...entry,
      isStudying,
      totalDailySeconds: Math.max(0, Math.floor(Number(entry.totalDailySeconds) || 0)),
      sessionStartedAt: isStudying
        ? Number.isFinite(rawStarted) && rawStarted > 0
          ? rawStarted
          : Date.now()
        : null,
    };
  }

  function hasAnyStudyingRemoteMember() {
    const myId = currentUser?.userId || "";
    for (const [uid, state] of studyRemoteStates.entries()) {
      if (uid && uid !== myId && state?.isStudying) return true;
    }
    return false;
  }

  function isStudyViewVisible() {
    return Boolean(
      (typeof hubIsStudyOpen !== "undefined" && hubIsStudyOpen) ||
        (studyFocusView && !studyFocusView.hidden)
    );
  }

  function updateStudyRemoteLiveTimers() {
    if (!studyGroupGrid) return;
    const myId = currentUser?.userId || "";
    studyGroupGrid.querySelectorAll("[data-study-member-timer]").forEach((el) => {
      const uid = el.dataset.studyMemberTimer || "";
      if (!uid || (myId && uid === myId)) return;
      const nextMemberText = formatStudyHms(getMemberLiveSeconds(uid));
      if (el.textContent !== nextMemberText) {
        el.textContent = nextMemberText;
      }
    });
  }

  function syncStudyRemoteTickLoop() {
    const shouldRun = isStudyViewVisible() && hasAnyStudyingRemoteMember();
    if (shouldRun) {
      updateStudyRemoteLiveTimers();
      if (!studyRemoteTickInterval) {
        studyRemoteTickInterval = setInterval(() => {
          if (!isStudyViewVisible() || !hasAnyStudyingRemoteMember()) {
            stopStudyRemoteTickLoop();
            return;
          }
          updateStudyRemoteLiveTimers();
        }, 1000);
      }
    } else {
      stopStudyRemoteTickLoop();
    }
  }

  function stopStudyRemoteTickLoop() {
    if (studyRemoteTickInterval) {
      clearInterval(studyRemoteTickInterval);
      studyRemoteTickInterval = null;
    }
  }

  function startStudyTickLoop() {
    stopStudyTickLoop();
    updateStudyLiveTimers();
    studyTickInterval = setInterval(updateStudyLiveTimers, 1000);
    syncStudyRemoteTickLoop();
  }

  function stopStudyTickLoop() {
    clearInterval(studyTickInterval);
    studyTickInterval = null;
  }

  function switchStudyTab(tabName) {
    const order = ["timer", "books", "insights", "events"];
    const normalized = tabName === "planner" ? "events" : tabName;
    const idx = Math.max(0, order.indexOf(normalized));
    studyActiveTab = order[idx];
    studyTabsTrack?.style.setProperty("--study-tab-idx", String(idx));
    studyTabBtns.forEach((btn) => {
      const active = btn.dataset.studyTab === studyActiveTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    Object.entries(studyTabPanels).forEach(([key, panel]) => {
      if (!panel) return;
      const active = key === studyActiveTab;
      panel.hidden = !active;
      panel.classList.toggle("is-active", active);
    });
    if (studyActiveTab === "insights") renderStudyInsights();
    if (studyActiveTab === "books") renderStudyPdfLibrary();
    if (studyActiveTab === "events") renderStudyEvents();
    saveViewState();
  }

  function renderStudySubjects() {
    if (!studySubjectsList) return;
    studySubjectsList.innerHTML = studyData.subjects
      .map((subj) => {
        const isCurrent = subj.id === studyActiveSubjectId;
        const extra = isCurrent ? getCurrentUnflushedSec() : 0;
        const timeStr = formatStudyHms(subj.seconds + extra);
        const menuOpen = studyOpenRowMenuId === subj.id;
        const editing = studyEditingSubjectId === subj.id;
        if (editing) {
          return `
            <li class="study-subject-row" data-study-subject-id="${escapeHtml(subj.id)}">
              <input type="text" class="study-input" data-study-rename-input maxlength="48" value="${escapeHtml(subj.name)}" />
              <button type="button" class="study-pill-btn is-accent" data-study-subj-action="save-rename">Save</button>
              <button type="button" class="study-pill-btn is-subtle" data-study-subj-action="cancel-rename">&times;</button>
            </li>
          `;
        }
        return `
          <li class="study-subject-row${isCurrent ? " is-active" : ""}${menuOpen ? " is-menu-open menu-open" : ""}" data-study-subject-id="${escapeHtml(subj.id)}">
            <button type="button" class="study-play-btn" data-study-subj-action="start" title="Start ${escapeHtml(subj.name)}" aria-label="Start studying ${escapeHtml(subj.name)}">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><polygon points="8,5.5 19,12 8,18.5"></polygon></svg>
            </button>
            <span class="study-subject-name" title="${escapeHtml(subj.name)}">${escapeHtml(subj.name)}</span>
            <span class="study-subject-time" data-study-subj-timer="${escapeHtml(subj.id)}">${timeStr}</span>
            <div class="study-subject-menu-wrap">
              <button type="button" class="study-dots-btn" data-study-subj-action="menu" aria-label="More options for ${escapeHtml(subj.name)}" aria-expanded="${menuOpen}">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                  <circle cx="12" cy="5.5" r="1.8"></circle>
                  <circle cx="12" cy="12" r="1.8"></circle>
                  <circle cx="12" cy="18.5" r="1.8"></circle>
                </svg>
              </button>
            </div>
          </li>
        `;
      })
      .join("");
  }

  function renderStudyInsights() {
    const total = getTotalDailyStudySeconds();
    if (studyInsightTotal) studyInsightTotal.textContent = formatStudyHms(total);
    const enriched = studyData.subjects
      .map((s) => ({
        name: s.name,
        sec: Math.max(0, Math.floor(s.seconds)) + (s.id === studyActiveSubjectId ? getCurrentUnflushedSec() : 0),
      }))
      .sort((a, b) => b.sec - a.sec);
    if (studyInsightTop) {
      studyInsightTop.textContent = enriched[0]?.sec > 0 ? enriched[0].name : "—";
    }
    if (studyBreakdownList) {
      const scaleHtml = '<div class="study-scale-hint" aria-hidden="true"><span>0h</span><span>9h</span><span>18h/day max</span></div>';
      const rowsHtml = enriched
        .map((row) => {
          const clampedSec = clampDailyStudySeconds(row.sec);
          const rawPct = clampedSec > 0 ? Math.min(100, (clampedSec / MAX_DAILY_STUDY_SECONDS) * 100) : 0;
          const fillPct = clampedSec > 0 ? Math.max(2, Number(rawPct.toFixed(2))) : 0;
          const pctLabel =
            clampedSec > 0
              ? rawPct < 1
                ? rawPct.toFixed(1)
                : String(Math.round(rawPct))
              : "0";
          return `
            <div class="study-breakdown-row">
              <div class="study-breakdown-head">
                <span class="study-breakdown-name">${escapeHtml(row.name)}</span>
                <span class="study-breakdown-meta">${formatStudyHms(clampedSec)} · ${pctLabel}%</span>
              </div>
              <div class="study-progress-track">
                <div class="study-progress-fill${clampedSec > 0 ? " is-nonzero" : ""}" style="width:${fillPct}%"></div>
              </div>
            </div>
          `;
        })
        .join("");
      studyBreakdownList.innerHTML = `${scaleHtml}${rowsHtml}`;
    }
  }

  function buildStudyEventItemHtml({ ev, meta }) {
    return `
      <li class="study-event-item${meta.isPast ? " is-past" : ""}" data-study-event-id="${escapeHtml(ev.id)}">
        <div class="study-event-body">
          <span class="study-event-title" title="${escapeHtml(ev.title)}">${escapeHtml(ev.title)}</span>
          <span class="study-event-datetime">${escapeHtml(formatStudyEventDateTime(ev.date, ev.time))}</span>
        </div>
        ${meta.label ? `<span class="study-event-badge${meta.cls ? ` ${meta.cls}` : ""}">${escapeHtml(meta.label)}</span>` : ""}
        <button type="button" class="study-event-del-btn" data-study-event-action="del" aria-label="Delete ${escapeHtml(ev.title)}" title="Delete event">&times;</button>
      </li>
    `;
  }

  function renderStudyEventsCalendar(sortedEvents) {
    if (!studyEventsCalGrid || !studyEventsCalLabel) return;
    const year = studyEventsViewYear;
    const month = studyEventsViewMonth;
    const monthStart = new Date(year, month, 1);
    studyEventsCalLabel.textContent = monthStart.toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
    });

    const todayKey = getLocalStudyDateKey();
    const eventsByDate = new Map();
    (sortedEvents || []).forEach((ev) => {
      const list = eventsByDate.get(ev.date) || [];
      list.push(ev);
      eventsByDate.set(ev.date, list);
    });

    const firstWeekday = monthStart.getDay(); // 0 = Sun
    const gridStart = new Date(year, month, 1 - firstWeekday);
    const cells = [];

    for (let i = 0; i < 42; i += 1) {
      const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const dayNum = String(d.getDate()).padStart(2, "0");
      const dateKey = `${y}-${m}-${dayNum}`;
      const isOutside = d.getMonth() !== month;
      const isToday = dateKey === todayKey;
      const isSelected = dateKey === studyEventsSelectedDate;
      const holidays = getStudyHolidaysForDate(dateKey);
      const dayEvents = eventsByDate.get(dateKey) || [];
      const hasHoliday = holidays.some((h) => h.kind === "holiday");
      const hasOccasion = holidays.some((h) => h.kind === "occasion");
      const hasEvent = dayEvents.length > 0;

      const tipParts = [];
      holidays.forEach((h) => tipParts.push(h.name));
      if (dayEvents.length > 0) {
        tipParts.push(`${dayEvents.length} event${dayEvents.length === 1 ? "" : "s"}`);
      }
      const titleAttr = tipParts.length > 0 ? ` title="${escapeHtml(tipParts.join(" · "))}"` : "";

      const dots = [];
      if (hasHoliday) dots.push('<i class="study-cal-dot is-holiday"></i>');
      if (hasOccasion) dots.push('<i class="study-cal-dot is-occasion"></i>');
      if (hasEvent) dots.push('<i class="study-cal-dot is-event"></i>');
      const dotsHtml = dots.length > 0 ? `<span class="study-cal-dots" aria-hidden="true">${dots.join("")}</span>` : "";

      cells.push(`
        <button
          type="button"
          class="study-events-cal-cell${isOutside ? " is-outside" : ""}${isToday ? " is-today" : ""}${isSelected ? " is-selected" : ""}"
          data-study-cal-date="${dateKey}"
          role="gridcell"
          aria-selected="${String(isSelected)}"
          aria-label="${escapeHtml(`${d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}${tipParts.length ? ` — ${tipParts.join(", ")}` : ""}`)}"${titleAttr}
        >
          <span>${d.getDate()}</span>
          ${dotsHtml}
        </button>
      `);
    }

    studyEventsCalGrid.innerHTML = cells.join("");
  }

  function renderStudyEventsSelectedDate(sortedEvents) {
    if (!studyEventsSelectedLabel || !studyEventsSelectedList || !studyEventsSelectedEmpty) return;
    const dateKey = studyEventsSelectedDate || getLocalStudyDateKey();
    const parts = dateKey.split("-").map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      const dt = new Date(parts[0], parts[1] - 1, parts[2]);
      studyEventsSelectedLabel.textContent = dt.toLocaleDateString(undefined, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    } else {
      studyEventsSelectedLabel.textContent = dateKey;
    }

    const holidays = getStudyHolidaysForDate(dateKey);
    const dayEvents = (sortedEvents || [])
      .filter((ev) => ev.date === dateKey)
      .map((ev) => ({ ev, meta: getStudyEventRelativeMeta(ev.date, ev.time) }));

    if (studyEventsSelectedHolidays) {
      studyEventsSelectedHolidays.hidden = holidays.length === 0;
      studyEventsSelectedHolidays.innerHTML = holidays
        .map(
          (h) => `
            <div class="study-holiday-pill${h.kind === "occasion" ? " is-occasion" : ""}">
              <span class="study-cal-dot ${h.kind === "occasion" ? "is-occasion" : "is-holiday"}" aria-hidden="true"></span>
              <span>${escapeHtml(h.name)}</span>
              <span class="study-holiday-tag">${h.kind === "occasion" ? "Occasion" : "Holiday"}</span>
            </div>
          `
        )
        .join("");
    }

    studyEventsSelectedList.innerHTML = dayEvents.map(buildStudyEventItemHtml).join("");
    studyEventsSelectedEmpty.hidden = holidays.length > 0 || dayEvents.length > 0;
    if (studyEventsSelectedCount) {
      studyEventsSelectedCount.textContent = String(holidays.length + dayEvents.length);
    }
  }

  function renderStudyEvents() {
    if (!studyEventsUpcomingList || !studyEventsEmpty) return;
    const roomCode = getStudyActiveRoomCode();
    const expectedKey = getStudyEventsStorageKey(roomCode);
    if (studyRoomEventsRoomKey !== expectedKey) {
      loadStudyRoomEventsLocal(roomCode);
    }
    const sorted = sortStudyEventsList(studyRoomEvents);
    const upcoming = [];
    const past = [];
    sorted.forEach((ev) => {
      const meta = getStudyEventRelativeMeta(ev.date, ev.time);
      if (meta.isPast) past.push({ ev, meta });
      else upcoming.push({ ev, meta });
    });
    // Show most recent past events first
    past.reverse();

    renderStudyEventsCalendar(sorted);
    renderStudyEventsSelectedDate(sorted);

    studyEventsUpcomingList.innerHTML = upcoming.map(buildStudyEventItemHtml).join("");
    studyEventsEmpty.hidden = upcoming.length > 0;
    if (studyEventsUpcomingCount) studyEventsUpcomingCount.textContent = String(upcoming.length);

    if (studyEventsPastSection && studyEventsPastList && studyEventsPastCount) {
      studyEventsPastSection.hidden = past.length === 0;
      studyEventsPastCount.textContent = String(past.length);
      studyEventsPastList.innerHTML = past.map(buildStudyEventItemHtml).join("");
    }
  }

  function getMemberLiveSeconds(uid) {
    if (currentUser?.userId && uid === currentUser.userId) {
      return getTotalDailyStudySeconds();
    }
    const remote = studyRemoteStates.get(uid);
    if (!remote) return 0;
    const base = Math.max(0, Math.floor(Number(remote.totalDailySeconds) || 0));
    if (remote.isStudying && remote.sessionStartedAt) {
      return base + Math.max(0, Math.floor((Date.now() - Number(remote.sessionStartedAt)) / 1000));
    }
    return base;
  }

  function renderStudyGroupGrid() {
    if (!studyGroupGrid) return;
    if (studyGroupRoomName) {
      studyGroupRoomName.textContent = String(currentRoomState?.roomName || "Study Room").trim() || "Study Room";
    }
    const participants = Array.isArray(currentRoomState?.participants)
      ? currentRoomState.participants
      : currentUser
      ? [currentUser]
      : [];

    let studyingCount = 0;
    const visibleParticipants = [];
    participants.forEach((member) => {
      const uid = String(member?.userId || "");
      const isSelf = Boolean(currentUser?.userId && uid === currentUser.userId);
      const state = isSelf
        ? {
            isStudying: studyIsStudying,
            subject: getActiveStudySubject()?.name || "",
            camOn: studyCamOn,
            micOn: studyMicOn,
            currentActivity: studyLocalActivity,
          }
        : studyRemoteStates.get(uid) || {
            isStudying: false,
            subject: "",
            camOn: false,
            micOn: false,
            currentActivity: null,
          };
      if (state.isStudying) studyingCount += 1;
      if (!studyHideOthers || isSelf) {
        visibleParticipants.push({ member, uid, isSelf, state });
      }
    });

    studyGroupGrid.innerHTML = visibleParticipants
      .map(({ member, uid, isSelf, state }) => {
        const avatarSrc = resolveAssetSrc(member?.profilePic, "img/dev.jpg");
        const timerStr = formatStudyHms(getMemberLiveSeconds(uid));
        const act = state.currentActivity && state.currentActivity.isPlaying ? state.currentActivity : null;
        const badgeHtml = act
          ? `<span class="study-lamp-badge is-platform" role="button" tabindex="0" aria-label="${escapeHtml(
              `${getStudyActivityVerb(act.platformKey)} ${act.platform}: ${act.title}`
            )}">${getStudyPlatformBadgeSvg(act.platformKey, 12)}</span>`
          : `<span class="study-lamp-badge" aria-hidden="true">${state.isStudying ? STUDY_LAMP_SVG : STUDY_IDLE_SVG}</span>`;
        const micHtml = state.micOn
          ? `<span class="study-desk-mic-badge" title="Microphone active" aria-label="Microphone active">${STUDY_MIC_BADGE_SVG}</span>`
          : "";
        return `
          <div class="study-desk-tile${state.isStudying ? " is-studying" : ""}${isSelf ? " is-self" : ""}" role="listitem" data-study-member="${escapeHtml(uid)}"${act ? ' data-study-activity="1"' : ""}>
            ${micHtml}
            <div class="study-desk-avatar-wrap">
              <img class="study-desk-avatar" src="${escapeHtml(avatarSrc)}" alt="" />
              ${badgeHtml}
            </div>
            <span class="study-desk-name">${escapeHtml(member?.fullName || "Jammer")}</span>
            <span class="study-desk-timer" data-study-member-timer="${escapeHtml(uid)}">${timerStr}</span>
            ${state.isStudying && state.subject ? `<span class="study-desk-subject">${escapeHtml(state.subject)}</span>` : ""}
          </div>
        `;
      })
      .join("");

    syncStudyTileMediaElements();
    syncStudyRemoteTickLoop();

    if (studyGroupCount) {
      studyGroupCount.textContent = `${studyingCount} ${studyingCount === 1 ? "member" : "members"} Studying`;
    }
  }

  function renderStudyTimeline() {
    if (!studyTimelineList) return;
    const rows = [];
    const sessions = Array.isArray(studyData.sessions) ? studyData.sessions : [];
    sessions.slice(0, 10).forEach((s) => {
      rows.push(`
        <div class="study-timeline-row">
          <span class="study-timeline-name">${escapeHtml(s.subject || "Study")}</span>
          <span class="study-timeline-meta">${escapeHtml(s.startLabel || "")} · ${formatStudyHms(s.seconds)}</span>
        </div>
      `);
    });
    if (rows.length === 0) {
      studyData.subjects
        .filter((s) => (Number(s.seconds) || 0) > 0 || s.id === studyActiveSubjectId)
        .forEach((s) => {
          const extra = s.id === studyActiveSubjectId ? getCurrentUnflushedSec() : 0;
          rows.push(`
            <div class="study-timeline-row">
              <span class="study-timeline-name">${escapeHtml(s.name)}</span>
              <span class="study-timeline-meta">${formatStudyHms(s.seconds + extra)}</span>
            </div>
          `);
        });
    }
    studyTimelineList.innerHTML =
      rows.length > 0
        ? rows.join("")
        : '<p class="study-empty-text">Start and stop a focus session to build today\'s timeline.</p>';
  }

  let studyLastLogSyncAt = 0;
  function updateStudyLiveTimers() {
    if (checkStudyMidnightRollover()) return;
    const dailyTotal = getTotalDailyStudySeconds();
    const dailyTotalText = formatStudyHms(dailyTotal);
    if (studyDailyTotalEl && studyDailyTotalEl.textContent !== dailyTotalText) {
      studyDailyTotalEl.textContent = dailyTotalText;
    }
    if (studyFocusSelfDaily && studyFocusSelfDaily.textContent !== dailyTotalText) {
      studyFocusSelfDaily.textContent = dailyTotalText;
    }
    if (studyIsStudying && dailyTotal > 0 && Date.now() - studyLastLogSyncAt >= 30000) {
      studyLastLogSyncAt = Date.now();
      syncStudyLogToServer(dailyTotal, false);
    }
    if (hubActiveLeftDrawer === "reports") {
      renderHubReportsUI();
    }

    if (studyFocusView && !studyFocusView.hidden) {
      const subj = getActiveStudySubject();
      const sessionSec = getCurrentSessionElapsedSec();
      const unflushedSec = getCurrentUnflushedSec();
      const targetSec = studyPomodoroMinutes * 60;
      if (studyClockMode === "timer" && studyIsStudying && sessionSec >= targetSec) {
        toggleStudyFocusPause();
        showGlobalToast?.("Focus timer finished!", 3200);
      }
      const displaySec =
        studyPrimaryTimer === "daily"
          ? dailyTotal
          : studyClockMode === "timer"
          ? Math.max(0, targetSec - sessionSec)
          : sessionSec;
      if (studyFocusLabel) {
        const nextLabel =
          studyPrimaryTimer === "daily"
            ? "Total daily study time"
            : studyClockMode === "timer"
            ? "Focus countdown timer"
            : "Current focus time";
        if (studyFocusLabel.textContent !== nextLabel) {
          studyFocusLabel.textContent = nextLabel;
        }
      }
      if (studyFocusSessionTime) {
        const nextSessionText = formatStudyHms(displaySec, studyPrimaryTimer !== "daily");
        if (studyFocusSessionTime.textContent !== nextSessionText) {
          studyFocusSessionTime.textContent = nextSessionText;
        }
      }
      if (studyFocusSubjectTime && subj) {
        const nextSubjText = formatStudyHms(subj.seconds + unflushedSec);
        if (studyFocusSubjectTime.textContent !== nextSubjText) {
          studyFocusSubjectTime.textContent = nextSubjText;
        }
      }
      studyGroupGrid?.querySelectorAll("[data-study-member-timer]").forEach((el) => {
        const nextMemberText = formatStudyHms(getMemberLiveSeconds(el.dataset.studyMemberTimer || ""));
        if (el.textContent !== nextMemberText) {
          el.textContent = nextMemberText;
        }
      });
      if (studyTimelineVisible) renderStudyTimeline();
    } else if (studyActiveTab === "timer" && studyActiveSubjectId) {
      const subj = getActiveStudySubject();
      const rowTimer = studySubjectsList?.querySelector(`[data-study-subj-timer="${studyActiveSubjectId}"]`);
      if (rowTimer && subj) {
        const nextRowText = formatStudyHms(subj.seconds + getCurrentUnflushedSec());
        if (rowTimer.textContent !== nextRowText) {
          rowTimer.textContent = nextRowText;
        }
      }
    } else if (studyActiveTab === "insights") {
      if (studyInsightTotal && studyInsightTotal.textContent !== dailyTotalText) {
        studyInsightTotal.textContent = dailyTotalText;
      }
    }
  }

  function showStudyFocusView(subjectId) {
    const subj = studyData.subjects.find((s) => s.id === subjectId);
    if (!subj) return;
    if (studyActiveSubjectId && studyActiveSubjectId !== subjectId) {
      commitActiveStudySessionToSubject();
    }
    studyActiveSubjectId = subj.id;
    studySessionAccumulatedSec = 0;
    studySessionSavedInActiveRun = 0;
    studySessionStartedAt = Date.now();
    studySessionWallStartedAt = studySessionStartedAt;
    studyIsStudying = true;
    closeStudyRowMenuPortal();
    setStudyFeaturesOpen(false);
    setStudyMoreMenuOpen(false);
    applyStudyThemeAndBadges();
    updateStudySelfActivityBadge();

    if (studyFocusSubjectName) studyFocusSubjectName.textContent = subj.name;
    if (studyFocusSelfAvatar) studyFocusSelfAvatar.src = resolveAssetSrc(currentUser?.profilePic, "img/dev.jpg");
    studySelfAvatarWrap?.classList.add("is-studying");
    studyFocusPauseBtn?.classList.remove("is-paused");
    studyFocusPauseBtn?.setAttribute("aria-label", "Pause focus timer");
    studyFocusPauseBtn?.setAttribute("title", "Pause");

    if (studyHubView) studyHubView.hidden = true;
    if (studyFocusView) studyFocusView.hidden = false;

    emitStudyTimerEvent("study-timer-start", { isStudying: true, subject: subj.name });
    const roomId = window.__jammingRoomHub?.getActiveRoomCode?.() || activeRoomCode || "";
    if (roomId) socket.emit("study-timer-request-sync", { roomId });
    renderStudyGroupGrid();
    startStudyTickLoop();
    saveViewState();
  }

  function commitActiveStudySessionToSubject() {
    const subj = getActiveStudySubject();
    flushActiveStudyDeltaToSubject();
    const totalRunSec = studySessionSavedInActiveRun;
    if (subj && totalRunSec > 0) {
      if (!Array.isArray(studyData.sessions)) studyData.sessions = [];
      const started = new Date(studySessionWallStartedAt || Date.now() - totalRunSec * 1000);
      const startLabel = started.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
      studyData.sessions.unshift({
        id: `ses_${Date.now().toString(36)}`,
        subject: subj.name,
        seconds: totalRunSec,
        startLabel,
      });
      if (studyData.sessions.length > 30) studyData.sessions.length = 30;
      saveStudyData();
      syncStudyLogToServer(getTotalDailyStudySeconds(), true);
    }
    studySessionSavedInActiveRun = 0;
    studySessionAccumulatedSec = 0;
    studySessionStartedAt = null;
    studySessionWallStartedAt = null;
    studyIsStudying = false;
  }

  function stopStudyFocusSession() {
    const subjName = getActiveStudySubject()?.name || "";
    const wasActive = Boolean(studyActiveSubjectId || studyIsStudying || studySessionSavedInActiveRun > 0 || studySessionAccumulatedSec > 0);
    stopStudyTickLoop();
    commitActiveStudySessionToSubject();
    studyActiveSubjectId = null;
    studySelfAvatarWrap?.classList.remove("is-studying");
    hideStudyActivityTooltip();
    setStudyMoreMenuOpen(false);
    stopStudyMedia({ stopCam: true, stopMic: true, emitStop: true });
    if (wasActive) {
      emitStudyTimerEvent("study-timer-stop", { isStudying: false, subject: subjName });
    }
    if (studyFocusView) studyFocusView.hidden = true;
    if (studyHubView) studyHubView.hidden = false;
    renderStudySubjects();
    renderStudyInsights();
    renderStudyGroupGrid();
    updateStudyLiveTimers();
    syncStudyRemoteTickLoop();
    saveViewState();
  }

  function pauseStudyForTabSwitch() {
    if (studyAllowTabSwitch || !studyIsStudying || !studyActiveSubjectId) return false;
    const subjName = getActiveStudySubject()?.name || "Subject";
    flushActiveStudyDeltaToSubject();
    syncStudyLogToServer(getTotalDailyStudySeconds(), true);
    studyIsStudying = false;
    stopStudyTickLoop();
    studyFocusPauseBtn?.classList.add("is-paused");
    studyFocusPauseBtn?.setAttribute("aria-label", "Resume focus timer");
    studyFocusPauseBtn?.setAttribute("title", "Resume");
    studySelfAvatarWrap?.classList.remove("is-studying");
    emitStudyTimerEvent("study-timer-pause", { isStudying: false, subject: subjName });
    renderStudySubjects();
    renderStudyInsights();
    renderStudyGroupGrid();
    updateStudyLiveTimers();
    syncStudyRemoteTickLoop();
    return true;
  }

  function toggleStudyFocusPause() {
    if (!studyActiveSubjectId) return;
    if (studyIsStudying) {
      flushActiveStudyDeltaToSubject();
      studyIsStudying = false;
      stopStudyTickLoop();
      studyFocusPauseBtn?.classList.add("is-paused");
      studyFocusPauseBtn?.setAttribute("aria-label", "Resume focus timer");
      studyFocusPauseBtn?.setAttribute("title", "Resume");
      studySelfAvatarWrap?.classList.remove("is-studying");
      emitStudyTimerEvent("study-timer-pause", { isStudying: false });
      renderStudySubjects();
      renderStudyInsights();
    } else {
      studySessionStartedAt = Date.now();
      studyIsStudying = true;
      studyFocusPauseBtn?.classList.remove("is-paused");
      studyFocusPauseBtn?.setAttribute("aria-label", "Pause focus timer");
      studyFocusPauseBtn?.setAttribute("title", "Pause");
      studySelfAvatarWrap?.classList.add("is-studying");
      emitStudyTimerEvent("study-timer-start", { isStudying: true });
      startStudyTickLoop();
    }
    renderStudyGroupGrid();
    updateStudyLiveTimers();
    syncStudyRemoteTickLoop();
  }

  if (!studyVisibilityListenersBound) {
    studyVisibilityListenersBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        if (!studyAllowTabSwitch) pauseStudyForTabSwitch();
      } else if (document.visibilityState === "visible") {
        if (!checkStudyMidnightRollover() && studyIsStudying) {
          updateStudyLiveTimers();
        }
      }
    });
    window.addEventListener("focus", () => {
      if (!checkStudyMidnightRollover() && studyIsStudying) {
        updateStudyLiveTimers();
      }
    });
    window.addEventListener("pagehide", () => {
      if (!studyAllowTabSwitch) {
        pauseStudyForTabSwitch();
      } else if (studyIsStudying) {
        flushActiveStudyDeltaToSubject();
        syncStudyLogToServer(getTotalDailyStudySeconds(), true);
      }
    });
  }

  window.addEventListener("jamming:study-activity", (e) => {
    const next = sanitizeLocalStudyActivity(e.detail);
    const nextKey = next
      ? `${next.platformKey}|${next.platform}|${next.title}|1`
      : "";
    if (nextKey === studyLastActivityKey) return;
    studyLastActivityKey = nextKey;
    studyLocalActivity = next;
    updateStudySelfActivityBadge();
    const roomId = getStudyActiveRoomCode();
    if (roomId && currentUser?.userId) {
      socket.emit("study-activity-update", {
        roomId,
        currentActivity: studyLocalActivity,
      });
    }
    if (studyFocusView && !studyFocusView.hidden) {
      renderStudyGroupGrid();
    }
  });

  // Event Listeners
  window.__jammingStudyPersistence = {
    getState: () => ({
      studyTab: studyActiveTab || "timer",
      studyView: studyFocusView && !studyFocusView.hidden ? "focus" : "hub",
      studySubjectId: studyActiveSubjectId || null,
    }),
  };

  window.addEventListener("jamming:hub-study-restore", (e) => {
    const { studyTab, studyView, studySubjectId } = e.detail || {};
    if (studyTab && ["timer", "books", "insights", "events", "planner"].includes(studyTab)) {
      switchStudyTab(studyTab === "planner" ? "events" : studyTab);
    }
    if (studyView === "focus") {
      const targetSubj =
        (studySubjectId && studyData.subjects.find((s) => s.id === studySubjectId)) ||
        (studyActiveSubjectId && studyData.subjects.find((s) => s.id === studyActiveSubjectId)) ||
        studyData.subjects[0] ||
        null;
      if (targetSubj) {
        studyActiveSubjectId = targetSubj.id;
        if (studyFocusSubjectName) studyFocusSubjectName.textContent = targetSubj.name;
        if (studyFocusSelfAvatar) {
          studyFocusSelfAvatar.src = resolveAssetSrc(currentUser?.profilePic, "img/dev.jpg");
        }
        if (studyHubView) studyHubView.hidden = true;
        if (studyFocusView) studyFocusView.hidden = false;
        renderStudyGroupGrid();
        updateStudyLiveTimers();
        syncStudyRemoteTickLoop();
      }
    } else {
      if (studyFocusView) studyFocusView.hidden = true;
      if (studyHubView) studyHubView.hidden = false;
    }
  });

  window.addEventListener("jamming:hub-study-toggle", (e) => {
    const { open, roomCode, preserveSession } = e.detail || {};
    if (open) {
      flushPendingStudyRolloverSync();
      if (studyDateLabel) studyDateLabel.textContent = formatStudyDateLabel();
      if (studyLoadedKey !== getStudyStorageKey(getLocalStudyDateKey())) loadStudyData();
      checkStudyMidnightRollover();
      if (studyEventDateInput && !studyEventDateInput.value) {
        studyEventDateInput.value = getLocalStudyDateKey();
      }
      renderStudySubjects();
      renderStudyPdfLibrary();
      renderStudyInsights();
      renderStudyEvents();
      updateStudySelfActivityBadge();
      updateStudyLiveTimers();
      if (roomCode) {
        socket.emit("study-timer-request-sync", { roomId: roomCode });
        fetchStudyRoomEventsFromServer(roomCode);
        if (studyLocalActivity && currentUser?.userId) {
          socket.emit("study-activity-update", {
            roomId: roomCode,
            currentActivity: studyLocalActivity,
          });
        }
      }
      if (studyIsStudying) {
        if (studyHubView) studyHubView.hidden = true;
        if (studyFocusView) studyFocusView.hidden = false;
        startStudyTickLoop();
      }
      if (studyFocusView && !studyFocusView.hidden) renderStudyGroupGrid();
      syncStudyRemoteTickLoop();
    } else {
      closeStudyRowMenuPortal();
      setStudyFeaturesOpen(false);
      setStudyMoreMenuOpen(false);
      hideStudyActivityTooltip();
      if (studyPdfExpanded) setStudyPdfExpanded(false);
      if (preserveSession) {
        // Keep active study timer & media running in background on <= 1024px panel switch
        return;
      }
      stopStudyRemoteTickLoop();
      stopStudyMedia({ stopCam: true, stopMic: true, emitStop: true });
      if (studyActiveSubjectId || studyIsStudying || studySessionSavedInActiveRun > 0 || studySessionAccumulatedSec > 0) {
        stopStudyFocusSession();
      } else {
        stopStudyTickLoop();
      }
    }
  });

  studyCloseBtn?.addEventListener("click", () => {
    closeStudyRowMenuPortal();
    setStudyMoreMenuOpen(false);
    hideStudyActivityTooltip();
    window.__jammingRoomHub?.setStudyOpen?.(false);
  });
  studyFocusCloseBtn?.addEventListener("click", () => {
    setStudyFeaturesOpen(false);
    setStudyMoreMenuOpen(false);
    hideStudyActivityTooltip();
    stopStudyMedia({ stopCam: true, stopMic: true, emitStop: true });
    window.__jammingRoomHub?.setStudyOpen?.(false);
  });

  studyTabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      closeStudyRowMenuPortal();
      switchStudyTab(btn.dataset.studyTab || "timer");
    });
  });

  studyPanelsScroll?.addEventListener("scroll", () => {
    if (studyOpenRowMenuId) closeStudyRowMenuPortal();
  }, { passive: true });

  // Tab 1: Subject Row Actions + Portal Menu
  function runStudySubjectAction(id, action, rowEl = null) {
    if (!id) return;
    const idx = studyData.subjects.findIndex((s) => s.id === id);
    if (idx === -1) return;

    if (action === "start") {
      showStudyFocusView(id);
    } else if (action === "rename") {
      closeStudyRowMenuPortal();
      studyEditingSubjectId = id;
      renderStudySubjects();
      const inp = studySubjectsList?.querySelector("[data-study-rename-input]");
      inp?.focus();
      inp?.select?.();
    } else if (action === "cancel-rename") {
      studyEditingSubjectId = null;
      renderStudySubjects();
    } else if (action === "save-rename") {
      const inp = rowEl?.querySelector("[data-study-rename-input]");
      const nextName = String(inp?.value || "").trim().slice(0, 48);
      if (nextName) {
        studyData.subjects[idx].name = nextName;
        saveStudyData();
      }
      studyEditingSubjectId = null;
      renderStudySubjects();
      renderStudyInsights();
    } else if (action === "reset") {
      closeStudyRowMenuPortal();
      studyData.subjects[idx].seconds = 0;
      if (studyActiveSubjectId === id) {
        studySessionAccumulatedSec = 0;
        studySessionSavedInActiveRun = 0;
        if (studyIsStudying) studySessionStartedAt = Date.now();
      }
      saveStudyData();
      renderStudySubjects();
      renderStudyInsights();
      updateStudyLiveTimers();
    } else if (action === "delete") {
      closeStudyRowMenuPortal();
      if (studyActiveSubjectId === id) stopStudyFocusSession();
      studyData.subjects.splice(idx, 1);
      saveStudyData();
      renderStudySubjects();
      renderStudyInsights();
      updateStudyLiveTimers();
    }
  }

  studySubjectsList?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-study-subj-action]");
    if (!btn) return;
    const row = btn.closest("[data-study-subject-id]");
    const id = row?.dataset?.studySubjectId || "";
    const action = btn.dataset.studySubjAction;
    if (action === "menu") {
      e.stopPropagation();
      openStudyRowMenuPortal(id, btn);
      return;
    }
    runStudySubjectAction(id, action, row);
  });

  studyRowMenuPortal?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-study-portal-action]");
    if (!btn || !studyOpenRowMenuId) return;
    e.stopPropagation();
    runStudySubjectAction(studyOpenRowMenuId, btn.dataset.studyPortalAction);
  });

  studySubjectsList?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches("[data-study-rename-input]")) {
      e.preventDefault();
      e.target.closest("[data-study-subject-id]")?.querySelector('[data-study-subj-action="save-rename"]')?.click();
    } else if (e.key === "Escape" && e.target.matches("[data-study-rename-input]")) {
      studyEditingSubjectId = null;
      renderStudySubjects();
    }
  });

  document.addEventListener("click", (e) => {
    if (
      studyOpenRowMenuId &&
      !e.target.closest(".study-subject-menu-wrap") &&
      !e.target.closest("#study-row-menu-portal")
    ) {
      closeStudyRowMenuPortal();
    }
    if (
      studyFeaturesOpen &&
      !e.target.closest("#study-features-popover") &&
      !e.target.closest("#study-focus-grid-toggle-btn")
    ) {
      setStudyFeaturesOpen(false);
    }
    if (
      studyMoreMenuOpen &&
      !e.target.closest("#study-more-menu") &&
      !e.target.closest("#study-focus-more-btn")
    ) {
      setStudyMoreMenuOpen(false);
    }
    if (
      studyActivityTooltipPinned &&
      !e.target.closest("#study-activity-tooltip") &&
      !e.target.closest("[data-study-activity='1']") &&
      !e.target.closest(".study-lamp-badge.is-platform")
    ) {
      hideStudyActivityTooltip();
    }
  });

  window.__jammingHandleStudyEscape = () => {
    if (studyPdfExpanded) {
      setStudyPdfExpanded(false);
      return true;
    }
    if (studyActivityTooltipAnchor) {
      hideStudyActivityTooltip();
      return true;
    }
    if (studyOpenRowMenuId) {
      closeStudyRowMenuPortal();
      return true;
    }
    if (studyMoreMenuOpen) {
      setStudyMoreMenuOpen(false);
      return true;
    }
    if (studyFeaturesOpen) {
      setStudyFeaturesOpen(false);
      return true;
    }
    return false;
  };

  // + Subject / + To-do Inline Forms
  studyOpenAddSubjectBtn?.addEventListener("click", () => {
    if (studyAddTodoForm) studyAddTodoForm.hidden = true;
    if (studyAddSubjectForm) studyAddSubjectForm.hidden = false;
    studyAddSubjectInput?.focus();
  });
  studyAddSubjectCancel?.addEventListener("click", () => {
    if (studyAddSubjectForm) studyAddSubjectForm.hidden = true;
    if (studyAddSubjectInput) studyAddSubjectInput.value = "";
  });
  studyAddSubjectForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = String(studyAddSubjectInput?.value || "").trim().slice(0, 48);
    if (!name) return;
    studyData.subjects.push({
      id: `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      name,
      seconds: 0,
    });
    saveStudyData();
    if (studyAddSubjectInput) studyAddSubjectInput.value = "";
    studyAddSubjectForm.hidden = true;
    renderStudySubjects();
    renderStudyInsights();
  });

  studyOpenAddTodoBtn?.addEventListener("click", () => {
    if (studyAddSubjectForm) studyAddSubjectForm.hidden = true;
    if (studyAddTodoForm) studyAddTodoForm.hidden = false;
    studyAddTodoInput?.focus();
  });
  studyAddTodoCancel?.addEventListener("click", () => {
    if (studyAddTodoForm) studyAddTodoForm.hidden = true;
    if (studyAddTodoInput) studyAddTodoInput.value = "";
  });
  studyAddTodoForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = String(studyAddTodoInput?.value || "").trim().slice(0, 120);
    if (!text) return;
    window.__jammingRoomHub?.addTask?.(text, { priority: "medium", tag: "Study" });
    if (studyAddTodoInput) studyAddTodoInput.value = "";
    studyAddTodoForm.hidden = true;
    showGlobalToast("Added to Today's Tasks.", 2200);
  });

  // Tab 2: Local Upload PDF Only Reader
  studyPdfUploadBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    studyPdfFileInput?.click();
  });
  studyPdfDropzone?.addEventListener("click", (e) => {
    if (e.target.closest("#study-pdf-upload-btn")) return;
    studyPdfFileInput?.click();
  });
  studyPdfDropzone?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      studyPdfFileInput?.click();
    }
  });
  studyPdfFileInput?.addEventListener("change", () => {
    handleStudyPdfFiles(studyPdfFileInput.files);
    studyPdfFileInput.value = "";
  });
  studyPdfDropzone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    studyPdfDropzone.classList.add("is-dragover");
  });
  studyPdfDropzone?.addEventListener("dragleave", (e) => {
    if (!studyPdfDropzone.contains(e.relatedTarget)) {
      studyPdfDropzone.classList.remove("is-dragover");
    }
  });
  studyPdfDropzone?.addEventListener("drop", (e) => {
    e.preventDefault();
    studyPdfDropzone.classList.remove("is-dragover");
    handleStudyPdfFiles(e.dataTransfer?.files);
  });
  studyPdfList?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-study-pdf-action]");
    if (!btn) return;
    const id = btn.closest("[data-study-pdf-id]")?.dataset?.studyPdfId || "";
    const idx = studyPdfItems.findIndex((item) => item.id === id);
    if (idx === -1) return;
    const action = btn.dataset.studyPdfAction;
    if (action === "select") {
      studyActivePdfId = id;
      studyPdfUseEmbedFallback = false;
      renderStudyPdfLibrary(true);
    } else if (action === "remove") {
      const [removed] = studyPdfItems.splice(idx, 1);
      revokeStudyPdfEntry(removed);
      if (studyActivePdfId === id) {
        studyActivePdfId = studyPdfItems[0]?.id || null;
        studyPdfUseEmbedFallback = false;
      }
      renderStudyPdfLibrary(true);
    }
  });
  studyPdfPrevPageBtn?.addEventListener("click", () => {
    const active = getActiveStudyPdf();
    if (!active) return;
    active.page = Math.max(1, (Number(active.page) || 1) - 1);
    updateStudyPdfViewerFrame(true);
  });
  studyPdfNextPageBtn?.addEventListener("click", () => {
    const active = getActiveStudyPdf();
    if (!active) return;
    active.page = Math.max(1, (Number(active.page) || 1) + 1);
    updateStudyPdfViewerFrame(true);
  });
  studyPdfPageInput?.addEventListener("change", () => {
    const active = getActiveStudyPdf();
    if (!active) return;
    const nextPage = Math.max(1, Math.floor(Number(studyPdfPageInput.value) || 1));
    active.page = nextPage;
    updateStudyPdfViewerFrame(true);
  });
  studyPdfZoomOutBtn?.addEventListener("click", () => {
    const active = getActiveStudyPdf();
    if (!active) return;
    active.zoom = Math.max(50, (Number(active.zoom) || 100) - 25);
    updateStudyPdfViewerFrame(true);
  });
  studyPdfZoomInBtn?.addEventListener("click", () => {
    const active = getActiveStudyPdf();
    if (!active) return;
    active.zoom = Math.min(250, (Number(active.zoom) || 100) + 25);
    updateStudyPdfViewerFrame(true);
  });
  studyPdfExpandBtn?.addEventListener("click", () => {
    setStudyPdfExpanded(!studyPdfExpanded);
  });
  studyPdfModalBackdrop?.addEventListener("click", () => {
    setStudyPdfExpanded(false);
  });
  attachStudyPdfFrameErrorHandlers(studyPdfIframe, true);
  attachStudyPdfFrameErrorHandlers(studyPdfEmbed, false);

  // Tab 4: Room Events Calendar & Event Form Listeners
  if (studyEventDateInput && !studyEventDateInput.value) {
    studyEventDateInput.value = studyEventsSelectedDate || getLocalStudyDateKey();
  }
  studyEventsPrevMonthBtn?.addEventListener("click", () => {
    studyEventsViewMonth -= 1;
    if (studyEventsViewMonth < 0) {
      studyEventsViewMonth = 11;
      studyEventsViewYear -= 1;
    }
    renderStudyEvents();
  });
  studyEventsNextMonthBtn?.addEventListener("click", () => {
    studyEventsViewMonth += 1;
    if (studyEventsViewMonth > 11) {
      studyEventsViewMonth = 0;
      studyEventsViewYear += 1;
    }
    renderStudyEvents();
  });
  studyEventsCalGrid?.addEventListener("click", (e) => {
    const cell = e.target.closest("[data-study-cal-date]");
    if (!cell) return;
    const picked = cell.dataset.studyCalDate || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(picked)) return;
    studyEventsSelectedDate = picked;
    const parts = picked.split("-").map(Number);
    if (parts[0] !== studyEventsViewYear || parts[1] - 1 !== studyEventsViewMonth) {
      studyEventsViewYear = parts[0];
      studyEventsViewMonth = parts[1] - 1;
    }
    if (studyEventDateInput) {
      studyEventDateInput.value = picked;
    }
    renderStudyEvents();
  });
  studyEventsAddForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = String(studyEventTitleInput?.value || "").trim().slice(0, 100);
    const date = String(studyEventDateInput?.value || "").trim();
    const time = String(studyEventTimeInput?.value || "").trim();
    if (!title) {
      showStudyEventsFeedback("Please enter an event title.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      showStudyEventsFeedback("Please choose a valid date.");
      return;
    }
    showStudyEventsFeedback("");
    const roomCode = getStudyActiveRoomCode();
    const newEvent = {
      id: `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      date,
      time: /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : "",
      createdBy: currentUser?.userId || "",
      createdByName: currentUser?.fullName || "You",
      createdAt: Date.now(),
    };
    studyRoomEvents = sortStudyEventsList([...studyRoomEvents, newEvent]);
    studyEventsSelectedDate = date;
    const dParts = date.split("-").map(Number);
    if (dParts.length === 3 && dParts.every(Number.isFinite)) {
      studyEventsViewYear = dParts[0];
      studyEventsViewMonth = dParts[1] - 1;
    }
    saveStudyRoomEventsLocal(roomCode);
    renderStudyEvents();

    if (studyEventTitleInput) studyEventTitleInput.value = "";
    if (studyEventTimeInput) studyEventTimeInput.value = "";

    if (roomCode && socket?.connected) {
      socket.emit("room-event-add", { roomCode, ...newEvent }, (ack) => {
        if (ack?.ok && Array.isArray(ack.events) && getStudyActiveRoomCode() === roomCode) {
          studyRoomEvents = sortStudyEventsList(ack.events);
          saveStudyRoomEventsLocal(roomCode);
          renderStudyEvents();
        } else if (ack && !ack.ok) {
          showStudyEventsFeedback(ack.error || "Saved locally on this device.");
        }
      });
    }
  });

  const handleStudyEventDeleteClick = (e) => {
    const btn = e.target.closest('[data-study-event-action="del"]');
    if (!btn) return;
    const id = btn.closest("[data-study-event-id]")?.dataset?.studyEventId || "";
    if (!id) return;
    const roomCode = getStudyActiveRoomCode();
    studyRoomEvents = studyRoomEvents.filter((ev) => ev.id !== id);
    saveStudyRoomEventsLocal(roomCode);
    renderStudyEvents();
    if (roomCode && socket?.connected) {
      socket.emit("room-event-delete", { roomCode, eventId: id }, (ack) => {
        if (ack?.ok && Array.isArray(ack.events) && getStudyActiveRoomCode() === roomCode) {
          studyRoomEvents = sortStudyEventsList(ack.events);
          saveStudyRoomEventsLocal(roomCode);
          renderStudyEvents();
        }
      });
    }
  };
  studyEventsSelectedList?.addEventListener("click", handleStudyEventDeleteClick);
  studyEventsUpcomingList?.addEventListener("click", handleStudyEventDeleteClick);
  studyEventsPastList?.addEventListener("click", handleStudyEventDeleteClick);

  socket.on("room-events-updated", ({ roomCode, events } = {}) => {
    const curRoom = getStudyActiveRoomCode();
    if (!curRoom || (roomCode && roomCode !== curRoom)) return;
    if (!Array.isArray(events)) return;
    studyRoomEventsRoomKey = getStudyEventsStorageKey(curRoom);
    studyRoomEvents = sortStudyEventsList(events);
    saveStudyRoomEventsLocal(curRoom);
    renderStudyEvents();
  });

  socket.on("room-updated", () => {
    if (studyFocusView && !studyFocusView.hidden) {
      renderStudyGroupGrid();
    }
    syncStudyRemoteTickLoop();
  });

  // Wake Lock helper
  async function toggleStudyWakeLock() {
    if (!navigator?.wakeLock?.request) {
      showGlobalToast?.("Keep screen on isn't supported in this browser.", 2600);
      return;
    }
    if (studyWakeLockWanted) {
      studyWakeLockWanted = false;
      try { await studyWakeLockSentinel?.release?.(); } catch (_) {}
      studyWakeLockSentinel = null;
      applyStudyThemeAndBadges();
      return;
    }
    try {
      const sentinel = await navigator.wakeLock.request("screen");
      studyWakeLockSentinel = sentinel;
      studyWakeLockWanted = true;
      sentinel.addEventListener?.("release", () => {
        if (studyWakeLockSentinel === sentinel) studyWakeLockSentinel = null;
        if (!document.hidden && !studyWakeLockWanted) applyStudyThemeAndBadges();
      });
      applyStudyThemeAndBadges();
    } catch (_) {
      studyWakeLockWanted = false;
      applyStudyThemeAndBadges();
    }
  }
  document.addEventListener("visibilitychange", async () => {
    if (!document.hidden && studyWakeLockWanted && !studyWakeLockSentinel && navigator?.wakeLock?.request) {
      try {
        studyWakeLockSentinel = await navigator.wakeLock.request("screen");
      } catch (_) {}
    }
  });

  // Safe arithmetic parser for mini-calculator (no eval / Function)
  function evaluateSafeCalcExpr(rawExpr) {
    const tokens = String(rawExpr || "")
      .replace(/×/g, "*")
      .replace(/÷/g, "/")
      .replace(/−/g, "-")
      .replace(/\s+/g, "")
      .match(/\d*\.?\d+|[+\-*/]/g);
    if (!tokens || tokens.length === 0) return "0";
    // Collapse leading unary minus
    const norm = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === "-" && (norm.length === 0 || ["+", "-", "*", "/"].includes(norm[norm.length - 1]))) {
        const next = tokens[i + 1];
        if (next !== undefined && /^\d*\.?\d+$/.test(next)) {
          norm.push(String(-parseFloat(next)));
          i++;
          continue;
        }
      }
      norm.push(tok);
    }
    if (["+", "-", "*", "/"].includes(norm[norm.length - 1])) norm.pop();
    if (norm.length === 0) return "0";
    // First pass: * and /
    const pass1 = [parseFloat(norm[0])];
    if (!Number.isFinite(pass1[0])) return "Error";
    for (let i = 1; i < norm.length; i += 2) {
      const op = norm[i];
      const rhs = parseFloat(norm[i + 1]);
      if (!Number.isFinite(rhs)) break;
      if (op === "*") pass1[pass1.length - 1] *= rhs;
      else if (op === "/") {
        if (rhs === 0) return "Error";
        pass1[pass1.length - 1] /= rhs;
      } else {
        pass1.push(op, rhs);
      }
    }
    // Second pass: + and -
    let total = pass1[0];
    for (let i = 1; i < pass1.length; i += 2) {
      const op = pass1[i];
      const rhs = pass1[i + 1];
      if (op === "+") total += rhs;
      else if (op === "-") total -= rhs;
    }
    if (!Number.isFinite(total)) return "Error";
    return String(Math.round(total * 1e9) / 1e9);
  }

  function updateStudyCalcDisplay() {
    if (studyCalcDisplay) studyCalcDisplay.textContent = studyCalcExpr || "0";
  }

  studyCalcKeys?.addEventListener("click", (e) => {
    const key = e.target.closest("[data-calc-key]")?.dataset?.calcKey;
    if (!key) return;
    if (key === "C") {
      studyCalcExpr = "0";
      studyCalcJustEvaluated = false;
    } else if (key === "back") {
      studyCalcExpr = studyCalcExpr.length > 1 ? studyCalcExpr.slice(0, -1) : "0";
      studyCalcJustEvaluated = false;
    } else if (key === "=") {
      studyCalcExpr = evaluateSafeCalcExpr(studyCalcExpr);
      studyCalcJustEvaluated = true;
    } else if (["+", "-", "×", "÷"].includes(key)) {
      if (studyCalcExpr === "Error") studyCalcExpr = "0";
      if (/[+\-×÷]$/.test(studyCalcExpr)) studyCalcExpr = studyCalcExpr.slice(0, -1) + key;
      else studyCalcExpr += key;
      studyCalcJustEvaluated = false;
    } else {
      if (studyCalcExpr === "0" || studyCalcExpr === "Error" || studyCalcJustEvaluated) {
        studyCalcExpr = key === "." ? "0." : key;
      } else {
        const lastNum = studyCalcExpr.split(/[+\-×÷]/).pop() || "";
        if (key === "." && lastNum.includes(".")) return;
        studyCalcExpr += key;
      }
      studyCalcJustEvaluated = false;
    }
    updateStudyCalcDisplay();
  });

  studyCalcCloseBtn?.addEventListener("click", () => {
    if (studyCalcWidget) studyCalcWidget.hidden = true;
    applyStudyThemeAndBadges();
  });

  // Drag mini-calculator inside #study-card
  (() => {
    if (!studyCalcDragHandle || !studyCalcWidget || !studyCardEl) return;
    let drag = null;
    studyCalcDragHandle.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      const cardRect = studyCardEl.getBoundingClientRect();
      const calcRect = studyCalcWidget.getBoundingClientRect();
      drag = {
        id: e.pointerId,
        dx: e.clientX - calcRect.left,
        dy: e.clientY - calcRect.top,
        cardLeft: cardRect.left,
        cardTop: cardRect.top,
        maxLeft: Math.max(4, cardRect.width - calcRect.width - 4),
        maxTop: Math.max(4, cardRect.height - calcRect.height - 4),
      };
      studyCalcDragHandle.setPointerCapture?.(e.pointerId);
    });
    studyCalcDragHandle.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const nextLeft = Math.max(4, Math.min(drag.maxLeft, e.clientX - drag.cardLeft - drag.dx));
      const nextTop = Math.max(4, Math.min(drag.maxTop, e.clientY - drag.cardTop - drag.dy));
      studyCalcWidget.style.right = "auto";
      studyCalcWidget.style.left = `${Math.round(nextLeft)}px`;
      studyCalcWidget.style.top = `${Math.round(nextTop)}px`;
    });
    const endDrag = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      studyCalcDragHandle.releasePointerCapture?.(e.pointerId);
      drag = null;
    };
    studyCalcDragHandle.addEventListener("pointerup", endDrag);
    studyCalcDragHandle.addEventListener("pointercancel", endDrag);
  })();

  // Pomodoro controls
  studyPomodoroBar?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pomo-min]");
    if (!btn) return;
    studyPomodoroMinutes = Math.max(1, Math.min(240, Number(btn.dataset.pomoMin) || 25));
    saveStudyPrefs();
    applyStudyThemeAndBadges();
    updateStudyLiveTimers();
  });
  studyPomoCustomInput?.addEventListener("input", () => {
    const val = Number(studyPomoCustomInput.value);
    if (!Number.isFinite(val) || val < 1) return;
    studyPomodoroMinutes = Math.min(240, Math.floor(val));
    saveStudyPrefs();
    applyStudyThemeAndBadges();
    updateStudyLiveTimers();
  });
  studyTimelineCloseBtn?.addEventListener("click", () => {
    studyTimelineVisible = false;
    if (studyTimelinePanel) studyTimelinePanel.hidden = true;
    applyStudyThemeAndBadges();
  });

  // Active Focus Controls & Features Popover
  studyFocusPauseBtn?.addEventListener("click", toggleStudyFocusPause);
  studyFocusStopBtn?.addEventListener("click", stopStudyFocusSession);
  studyFocusBackBtn?.addEventListener("click", () => {
    setStudyFeaturesOpen(false);
    setStudyMoreMenuOpen(false);
    hideStudyActivityTooltip();
    if (studyFocusView) studyFocusView.hidden = true;
    if (studyHubView) studyHubView.hidden = false;
    renderStudySubjects();
    renderStudyInsights();
    updateStudyLiveTimers();
    saveViewState();
  });
  studyFocusGridToggleBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setStudyFeaturesOpen(!studyFeaturesOpen);
  });
  studyFocusMoreBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setStudyMoreMenuOpen(!studyMoreMenuOpen);
  });
  studyMoreMenu?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-study-more-toggle]");
    if (!btn) return;
    const action = btn.dataset.studyMoreToggle;
    if (action === "camera") {
      toggleStudyCamera();
    } else if (action === "mic") {
      toggleStudyMic();
    } else if (action === "allowTabSwitch") {
      studyAllowTabSwitch = !studyAllowTabSwitch;
      saveStudyPrefs();
      syncStudyMoreMenuUI();
    }
  });

  // Activity badge / tile hover & mobile tap tooltip
  const bindStudyActivityTooltipEvents = (rootEl) => {
    if (!rootEl) return;
    rootEl.addEventListener("pointerover", (e) => {
      if (e.pointerType === "touch") return;
      const anchor = e.target.closest(".study-lamp-badge.is-platform, [data-study-activity='1']");
      if (!anchor || !rootEl.contains(anchor)) return;
      if (studyActivityTooltipAnchor === anchor && !studyActivityTooltipPinned) return;
      showStudyActivityTooltip(anchor, { pinned: false });
    });
    rootEl.addEventListener("pointerout", (e) => {
      if (e.pointerType === "touch" || studyActivityTooltipPinned) return;
      const fromAnchor = e.target.closest(".study-lamp-badge.is-platform, [data-study-activity='1']");
      if (!fromAnchor) return;
      const rel = e.relatedTarget;
      if (rel && fromAnchor.contains(rel)) return;
      hideStudyActivityTooltip();
    });
    rootEl.addEventListener("focusin", (e) => {
      const anchor = e.target.closest(".study-lamp-badge.is-platform");
      if (!anchor || !rootEl.contains(anchor)) return;
      showStudyActivityTooltip(anchor, { pinned: false });
    });
    rootEl.addEventListener("focusout", (e) => {
      const anchor = e.target.closest(".study-lamp-badge.is-platform");
      if (!anchor || studyActivityTooltipPinned) return;
      hideStudyActivityTooltip();
    });
    rootEl.addEventListener("click", (e) => {
      const anchor = e.target.closest(".study-lamp-badge.is-platform, [data-study-activity='1']");
      if (!anchor || !rootEl.contains(anchor)) return;
      const isBadge = Boolean(e.target.closest(".study-lamp-badge.is-platform"));
      const isTouch = window.matchMedia?.("(hover: none)").matches;
      if (!isBadge && !isTouch) return;
      e.stopPropagation();
      if (studyActivityTooltipPinned && studyActivityTooltipAnchor === anchor) {
        hideStudyActivityTooltip();
      } else {
        showStudyActivityTooltip(anchor, { pinned: true });
      }
    });
  };
  bindStudyActivityTooltipEvents(studySelfAvatarWrap);
  bindStudyActivityTooltipEvents(studyGroupGrid);
  studyFocusView?.querySelector(".study-focus-scroll")?.addEventListener(
    "scroll",
    () => {
      if (studyActivityTooltipAnchor) hideStudyActivityTooltip();
    },
    { passive: true }
  );

  studyFeaturesPopover?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-study-feat]");
    if (!btn || btn.disabled) return;
    const feat = btn.dataset.studyFeat;
    if (feat === "timeline") {
      studyTimelineVisible = !studyTimelineVisible;
      if (studyTimelinePanel) studyTimelinePanel.hidden = !studyTimelineVisible;
      if (studyTimelineVisible) renderStudyTimeline();
      setStudyFeaturesOpen(false);
    } else if (feat === "reports") {
      setStudyFeaturesOpen(false);
      window.__jammingRoomHub?.openDrawer?.("reports", true);
      return;
    } else if (feat === "stopwatch") {
      studyClockMode = "stopwatch";
      setStudyFeaturesOpen(false);
    } else if (feat === "calculator") {
      if (studyCalcWidget) studyCalcWidget.hidden = !studyCalcWidget.hidden;
      setStudyFeaturesOpen(false);
    } else if (feat === "books") {
      setStudyFeaturesOpen(false);
      if (studyFocusView) studyFocusView.hidden = true;
      if (studyHubView) studyHubView.hidden = false;
      switchStudyTab("books");
    } else if (feat === "events") {
      setStudyFeaturesOpen(false);
      if (studyFocusView) studyFocusView.hidden = true;
      if (studyHubView) studyHubView.hidden = false;
      switchStudyTab("events");
    } else if (feat === "music") {
      setStudyFeaturesOpen(false);
      window.__jammingRoomHub?.openDrawer?.("audio", false);
    } else if (feat === "whitenoise") {
      setStudyFeaturesOpen(false);
      window.__jammingRoomHub?.openDrawer?.("audio", true);
    } else if (feat === "theme") {
      const idx = STUDY_THEMES.findIndex((t) => t.key === studyTheme);
      studyTheme = STUDY_THEMES[(idx + 1) % STUDY_THEMES.length].key;
      studyThemeUserSelected = true;
      saveStudyPrefs();
    } else if (feat === "wakelock") {
      toggleStudyWakeLock();
      return;
    } else if (feat === "hideothers") {
      studyHideOthers = !studyHideOthers;
      saveStudyPrefs();
      renderStudyGroupGrid();
    } else if (feat === "primarytimer") {
      studyPrimaryTimer = studyPrimaryTimer === "session" ? "daily" : "session";
      saveStudyPrefs();
    }
    applyStudyThemeAndBadges();
    updateStudyLiveTimers();
  });

  // Socket.IO Study Timer Sync Listeners
  socket.on("study-timer-state", ({ roomId, states } = {}) => {
    const curRoom = getStudyActiveRoomCode();
    if (!curRoom || (roomId && roomId !== curRoom)) return;
    studyRemoteStates.clear();
    if (Array.isArray(states)) {
      states.forEach((raw) => {
        const entry = normalizeRemoteStudyState(raw);
        if (entry?.userId && entry.userId !== currentUser?.userId) {
          studyRemoteStates.set(entry.userId, entry);
        }
      });
    }
    if (studyFocusView && !studyFocusView.hidden) {
      renderStudyGroupGrid();
    }
    syncStudyRemoteTickLoop();
  });

  socket.on("study-timer-update", (raw = {}) => {
    const curRoom = getStudyActiveRoomCode();
    if (!curRoom || (raw.roomId && raw.roomId !== curRoom)) return;
    const entry = normalizeRemoteStudyState(raw);
    if (entry?.userId && entry.userId !== currentUser?.userId) {
      studyRemoteStates.set(entry.userId, entry);
      if (studyFocusView && !studyFocusView.hidden) {
        renderStudyGroupGrid();
      }
      syncStudyRemoteTickLoop();
    }
  });

  // Isolated Study Focus WebRTC Signaling Listeners (separate from Call drawer)
  socket.on("study-media-state", ({ roomId, userId, camOn, micOn, fromSocketId } = {}) => {
    const curRoom = getStudyActiveRoomCode();
    if (!curRoom || (roomId && roomId !== curRoom) || !userId || userId === currentUser?.userId) return;
    const prev = studyRemoteStates.get(userId) || {
      userId,
      isStudying: false,
      subject: "",
      totalDailySeconds: 0,
      sessionStartedAt: null,
      currentActivity: null,
    };
    studyRemoteStates.set(userId, { ...prev, camOn: Boolean(camOn), micOn: Boolean(micOn) });
    if (!camOn && !micOn) {
      closeStudyPeer(userId);
    } else if ((studyCamOn || studyMicOn) && fromSocketId) {
      sendStudyOfferToPeer(userId, fromSocketId);
    }
    if (studyFocusView && !studyFocusView.hidden) {
      renderStudyGroupGrid();
    }
  });

  socket.on("study-rtc-offer", async ({ offer, from, fromSocketId } = {}) => {
    if (!offer || !from || from === currentUser?.userId) return;
    const roomCode = getStudyActiveRoomCode();
    if (!roomCode) return;
    const peer = ensureStudyPeer(from, fromSocketId);
    const myId = currentUser?.userId || "";
    const polite = myId < from;
    const offerCollision = peer.makingOffer || peer.pc.signalingState !== "stable";
    peer.ignoreOffer = !polite && offerCollision;
    if (peer.ignoreOffer) return;
    try {
      await peer.pc.setRemoteDescription(offer);
      while (peer.pendingCandidates.length > 0) {
        const cand = peer.pendingCandidates.shift();
        await peer.pc.addIceCandidate(cand).catch(() => {});
      }
      applyLocalTracksToStudyPeer(peer.pc);
      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      socket.emit("study-rtc-answer", {
        roomCode,
        toUserId: from,
        toSocketId: fromSocketId || undefined,
        answer: peer.pc.localDescription,
      });
    } catch (_) {}
  });

  socket.on("study-rtc-answer", async ({ answer, from, fromSocketId } = {}) => {
    if (!answer || !from || from === currentUser?.userId) return;
    const peer = studyPeers.get(from);
    if (!peer) return;
    if (fromSocketId) peer.socketId = fromSocketId;
    try {
      await peer.pc.setRemoteDescription(answer);
      while (peer.pendingCandidates.length > 0) {
        const cand = peer.pendingCandidates.shift();
        await peer.pc.addIceCandidate(cand).catch(() => {});
      }
    } catch (_) {}
  });

  socket.on("study-rtc-ice", async ({ candidate, from } = {}) => {
    if (!candidate || !from || from === currentUser?.userId) return;
    const peer = studyPeers.get(from);
    if (!peer || peer.ignoreOffer) return;
    try {
      if (peer.pc.remoteDescription && peer.pc.remoteDescription.type) {
        await peer.pc.addIceCandidate(candidate);
      } else {
        peer.pendingCandidates.push(candidate);
      }
    } catch (_) {}
  });

  socket.on("study-rtc-stop", ({ from } = {}) => {
    if (!from || from === currentUser?.userId) return;
    closeStudyPeer(from);
    const prev = studyRemoteStates.get(from);
    if (prev) {
      studyRemoteStates.set(from, { ...prev, camOn: false, micOn: false });
    }
    if (studyFocusView && !studyFocusView.hidden) {
      renderStudyGroupGrid();
    }
  });

  // Initial load for Study date/tabs/prefs
  if (studyDateLabel) studyDateLabel.textContent = formatStudyDateLabel();
  loadStudyPrefs();
  loadStudyData();
  syncStudyMoreMenuUI();
  updateStudySelfActivityBadge();
  applyStudyThemeAndBadges();
  renderStudySubjects();
  switchStudyTab("timer");

  // PWA Service Worker
  if ("serviceWorker" in navigator) {
    const registerSw = () => navigator.serviceWorker.register("/sw.js").catch(() => {});
    if (document.readyState === "complete") registerSw();
    else window.addEventListener("load", registerSw);
  }

  isSection7Initialized = true;
  applyChatPreferences();
  verifyInitialAuthAndRoute();
});