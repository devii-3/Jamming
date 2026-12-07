window.addEventListener("DOMContentLoaded", () => {
  const socket = io(window.location.origin, {
    transports: ["websocket", "polling"],
    withCredentials: true,
  });

  let currentUser = null;
  let activeRoomCode = null;
  let typingTimeout = null;
  let selectedAvatar = "https://api.dicebear.com/9.x/thumbs/svg?seed=Moon";
  let enteredCode = "";
  let replyingTo = null;

  // Player state
  let activePlatform = null;
  let activePlayer = null;
  let currentMediaUrl = "";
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
  const renderedMessageIds = new Set();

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
  const createRoomBtn = document.getElementById("create-room-btn");
  const openJoinModalBtn = document.getElementById("open-join-modal-btn");
  const leaveRoomBtn = document.getElementById("leave-room-btn");

  const createModal = document.getElementById("create-modal");
  const closeCreateBtn = document.getElementById("close-create-btn");
  const existingRoomsWrapper = document.getElementById("existing-rooms-wrapper");
  const existingRoomsList = document.getElementById("existing-rooms-list");
  const createErrorMsg = document.getElementById("create-error-msg");
  const roomTypeCards = document.querySelectorAll(".room-type-card");
  let isCreatingRoom = false;

  const joinModal = document.getElementById("join-modal");
  const closeJoinBtn = document.getElementById("close-join-btn");
  const codeDisplay = document.getElementById("room-code-display");
  const joinErrorMsg = document.getElementById("join-error-msg");
  const numBtns = document.querySelectorAll(".num-btn");
  const clearBtn = document.getElementById("clear-code-btn");
  const backspaceBtn = document.getElementById("backspace-btn");
  const joinSubmitBtn = document.getElementById("join-submit-btn");

  const settingsModal = document.getElementById("settings-modal");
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
  const clearLocalCacheBtn = document.getElementById("clear-local-cache-btn");
  const clearCacheStatus = document.getElementById("clear-cache-status");

  const settingMsgSound = document.getElementById("setting-msg-sound");
  const previewMsgSoundBtn = document.getElementById("preview-msg-sound-btn");
  const settingCallSound = document.getElementById("setting-call-sound");
  const previewCallSoundBtn = document.getElementById("preview-call-sound-btn");
  const settingMuteSounds = document.getElementById("setting-mute-sounds");
  const settingUnreadBadge = document.getElementById("setting-unread-badge");
  const settingEmailNotifs = document.getElementById("setting-email-notifs");

  const settingsChangeBgBtn = document.getElementById("settings-change-bg-btn");
  const settingBlurSlider = document.getElementById("setting-blur-slider");
  const settingBlurValue = document.getElementById("setting-blur-value");
  const settingCompactChat = document.getElementById("setting-compact-chat");

  const settingMicSelect = document.getElementById("setting-mic-select");
  const settingCamSelect = document.getElementById("setting-cam-select");
  const settingEchoCancel = document.getElementById("setting-echo-cancel");
  const settingNoiseSuppression = document.getElementById("setting-noise-suppression");
  const settingMuteOnJoin = document.getElementById("setting-mute-on-join");

  const explorePerksBtn = document.getElementById("explore-perks-btn");
  const premiumPerksStatus = document.getElementById("premium-perks-status");

  const settingReducedMotion = document.getElementById("setting-reduced-motion");
  const settingTextSize = document.getElementById("setting-text-size");
  const settingTextSizeLabel = document.getElementById("setting-text-size-label");
  const settingHighContrast = document.getElementById("setting-high-contrast");

  const settingLanguage = document.getElementById("setting-language");
  const setting24hClock = document.getElementById("setting-24h-clock");

  const settingsWebsiteLink = document.getElementById("settings-website-link");
  const settingsWebsiteEmpty = document.getElementById("settings-website-empty");
  const settingsWebsiteEditBtn = document.getElementById("settings-website-edit-btn");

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
  const profileViewWebsiteRow = document.getElementById("profile-view-website-row");
  const profileViewWebsiteLabel = document.getElementById("profile-view-website-label");
  const pvWebsiteInput = document.getElementById("pv-website-input");
  const profileViewSpotifyConnRow = document.getElementById("profile-view-spotify-conn-row");
  const pvSaveBar = document.getElementById("pv-save-bar");
  const pvErrorMsg = document.getElementById("pv-error-msg");
  const pvCancelBtn = document.getElementById("pv-cancel-btn");
  const pvSaveBtn = document.getElementById("pv-save-btn");
  const pvFriendActionWrap = document.getElementById("pv-friend-action-wrap");
  const pvFriendBtn = document.getElementById("pv-friend-btn");
  const jammingGlobalToast = document.getElementById("jamming-global-toast");

  const helpModal = document.getElementById("help-modal");
  const closeHelpModalBtn = document.getElementById("close-help-modal-btn");
  const helpFaqTriggers = document.querySelectorAll(".help-faq-trigger");
  const helpFeedbackForm = document.getElementById("help-feedback-form");
  const helpFeedbackInput = document.getElementById("help-feedback-input");
  const helpFeedbackToast = document.getElementById("help-feedback-toast");

  const accountListeningPill = document.getElementById("account-listening-pill");
  const spotifyStatusBadge = document.getElementById("spotify-status-badge");
  const spotifyDisconnectedView = document.getElementById("spotify-disconnected-view");
  const connectSpotifyBtn = document.getElementById("connect-spotify-btn");
  const spotifyConnectedView = document.getElementById("spotify-connected-view");
  const spotifyNowPlayingCard = document.getElementById("spotify-now-playing-card");
  const spotifyAlbumArt = document.getElementById("spotify-album-art");
  const spotifyArtPlaceholder = document.getElementById("spotify-art-placeholder");
  const spotifySongLink = document.getElementById("spotify-song-link");
  const spotifyTrackArtist = document.getElementById("spotify-track-artist");
  const disconnectSpotifyBtn = document.getElementById("disconnect-spotify-btn");
  const spotifyErrorMsg = document.getElementById("spotify-error-msg");
  const dropdownListeningBadges = document.querySelectorAll(".dropdown-listening-badge");
  const p1ListeningBadge = document.getElementById("p1-listening-badge");
  const p2ListeningBadge = document.getElementById("p2-listening-badge");

  let uaEmailRevealed = false;
  let uaPhoneRevealed = false;
  let uaMiniMode = "";
  let activeSettingsTab = "account";
  let isProfileViewEditing = false;
  let profileViewTargetUser = null;
  let partnerProfileData = null;
  let globalToastTimer = null;
  let pvOriginal = {
    profilePic: "img/dev.jpg",
    fullName: "",
    status: "",
    pronouns: "",
    country: "",
    favoriteGenre: "",
    bio: "",
    website: "",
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
    appearance: "Appearance",
    voice: "Voice & Video",
    premium: "Premium",
    accessibility: "Accessibility",
    language: "Language & Time",
    connections: "Connections",
  };
  let appSettings = { ...DEFAULT_SETTINGS };
  try {
    const rawSettings = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (rawSettings) {
      appSettings = { ...DEFAULT_SETTINGS, ...JSON.parse(rawSettings) };
    }
  } catch (_) {}
  let audioCtx = null;

  // --- DOM ELEMENTS: ROOM & CHAT ---
  const displayRoomCode = document.getElementById("display-room-code");
  const activeRoomBadge = document.getElementById("active-room-badge");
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
  const videoStage = document.getElementById("video-stage");
  const playPauseBtn = document.getElementById("player-play-pause-btn");
  const timeDisplay = document.getElementById("player-time-display");
  const timelineSlider = document.getElementById("player-timeline");
  const platformBadge = document.getElementById("platform-badge");

  const boxTemplate = document.querySelector(".box-template");
  const movieSection = document.querySelector(".movie-section");
  const syncControlsBar = document.getElementById("sync-controls-bar");
  const syncHoverZone = document.getElementById("sync-bar-hover-zone");
  const toggleSyncBarBtn = document.getElementById("toggle-sync-bar-btn");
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

  document.querySelectorAll(".home-trigger").forEach((item) => {
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelectorAll(".logo.open").forEach((el) => el.classList.remove("open"));
      item.closest(".logo")?.blur();
      if (activeRoomCode) {
        partnerSpotifyTrack = null;
        renderSpotifyPresenceIndicators();
        resetRoomView(true);
      }
    });
  });

  document.querySelectorAll(".account-trigger").forEach((item) => {
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelectorAll(".logo.open").forEach((el) => el.classList.remove("open"));
      item.closest(".logo")?.blur();
      openProfileViewModal(false);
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
      openAccountSettingsModal();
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
  // 2. AUTHENTICATION & PROFILE SESSION
  // =========================================================================
  const updateProfileUI = () => {
    if (!currentUser) return;
    document.querySelectorAll(".user-display-name").forEach((el) => {
      el.textContent = currentUser.fullName;
    });
    document.querySelectorAll(".user-display-avatar").forEach((img) => {
      img.src = currentUser.profilePic || "img/dev.jpg";
    });
    if (p1Name) p1Name.textContent = currentUser.fullName;
    if (p1Avatar) p1Avatar.src = currentUser.profilePic || "img/dev.jpg";
    if (cinemaLocalAvatar) cinemaLocalAvatar.src = currentUser.profilePic || "img/dev.jpg";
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

  let activeBgLoadSeq = 0;

  function applyRandomBackground(forceNew = true) {
    if (!BG_WALLPAPERS.length) return;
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
      document.body.style.setProperty("--app-bg-image", `url("${selectedUrl}")`);
    };
    img.onerror = () => {
      if (loadSeq !== activeBgLoadSeq) return;
      document.body.style.removeProperty("--app-bg-image");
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

  function renderNotificationsPopup() {
    const requests = Array.isArray(currentUser?.friendRequests) ? currentUser.friendRequests : [];
    document.querySelectorAll(".notif-btn").forEach((btn) => {
      const listEl = btn.querySelector(".notif-popup-list");
      const emptyEl = btn.querySelector(".notif-popup-empty");
      if (listEl) {
        listEl.innerHTML = "";
        requests.forEach((reqItem) => {
          const item = document.createElement("div");
          item.className = "notif-req-item";

          const avatar = document.createElement("img");
          avatar.className = "notif-req-avatar";
          avatar.src = reqItem.profilePic || "img/dev.jpg";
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
        emptyEl.style.display = requests.length > 0 ? "none" : "block";
      }
    });
  }

  function respondToFriendRequest(fromUserId, action, acceptBtn, declineBtn) {
    if (!currentUser?.userId || !fromUserId) return;
    if (acceptBtn) acceptBtn.disabled = true;
    if (declineBtn) declineBtn.disabled = true;

    const reqEntry = (currentUser.friendRequests || []).find((r) => r.fromUserId === fromUserId);
    const senderName = reqEntry?.fullName || "Jammer";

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
        }
      }
    );
  }

  async function syncCurrentUserFromServer() {
    if (!currentUser?.userId) return;
    try {
      const res = await fetch(`/api/auth/profile?userId=${encodeURIComponent(currentUser.userId)}`);
      const data = await res.json().catch(() => null);
      if (res.ok && data?.user && currentUser?.userId === data.user.userId) {
        currentUser = { ...currentUser, ...data.user };
        localStorage.setItem("jamming_user", JSON.stringify(currentUser));
        updateProfileUI();
        renderNotificationsPopup();
        if (Array.isArray(currentUser.friendRequests) && currentUser.friendRequests.length > 0) {
          document.querySelectorAll(".notif-btn").forEach((b) => b.classList.add("has-unread"));
        }
      }
    } catch (_) {}
  }

  function completeAuth(userObj) {
    currentUser = userObj;
    localStorage.setItem("jamming_user", JSON.stringify(userObj));
    currentSpotifyTrack = null;
    partnerSpotifyTrack = null;
    spotifyErrorText = "";
    updateProfileUI();
    renderNotificationsPopup();
    if (Array.isArray(currentUser?.friendRequests) && currentUser.friendRequests.length > 0) {
      document.querySelectorAll(".notif-btn").forEach((b) => b.classList.add("has-unread"));
    }
    if (currentUser?.userId) {
      socket.emit("register-user", { userId: currentUser.userId });
    }
    renderSpotifyAccountCard();
    returnToLoginView();
    loginSection?.classList.remove("active");
    applyRandomBackground(true);
    if (currentUser?.spotifyConnected) {
      startSpotifyPolling(true);
    } else {
      stopSpotifyPolling();
    }
  }

  applyRandomBackground(false);

  const savedUser = localStorage.getItem("jamming_user");
  if (savedUser) {
    try {
      currentUser = JSON.parse(savedUser);
      updateProfileUI();
      renderNotificationsPopup();
      if (currentUser?.userId) {
        socket.emit("register-user", { userId: currentUser.userId });
        syncCurrentUserFromServer();
      }
      loginSection?.classList.remove("active");
    } catch (_) {
      localStorage.removeItem("jamming_user");
      loginSection?.classList.add("active");
    }
  } else {
    loginSection?.classList.add("active");
  }

  function resetRoomView(emitCallEnd = true) {
    endCall(emitCallEnd && Boolean(activeRoomCode && currentUser));
    if (activeRoomCode && currentUser) {
      socket.emit("leave-room", { roomCode: activeRoomCode, user: currentUser });
    }
    if (isCinemaActive()) exitCinemaMode();
    setSyncBarHidden(false);
    activeRoomCode = null;
    partnerUserId = null;
    partnerSocketId = null;
    partnerProfileData = null;
    mediaLoadSeq++;
    pendingSyncState = null;
    currentMediaUrl = "";
    clearTimeout(typingTimeout);
    clearTimeout(copyRoomCodeTimer);
    destroyActivePlayer();
    renderedMessageIds.clear();
    if (messagesContainer) messagesContainer.innerHTML = "";
    if (typingIndicator) typingIndicator.textContent = "";
    if (searchInput) searchInput.value = "";
    if (displayRoomCode) displayRoomCode.textContent = "------";
    gifPopover?.classList.remove("show");
    clearReplyTarget();
    partnerSpotifyTrack = null;
    renderSpotifyPresenceIndicators();
    if (section2) section2.style.display = "none";
    if (section1) section1.style.display = "block";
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

    renderSpotifyAccountCard();
    renderSpotifyPresenceIndicators();
    if (currentUser.spotifyConnected && !currentSpotifyTrack) {
      fetchSpotifyNowPlaying();
    }
  }

  function getProfileViewSnapshotFromUser() {
    return {
      profilePic: (currentUser?.profilePic || "img/dev.jpg").trim() || "img/dev.jpg",
      fullName: (currentUser?.fullName || "").trim(),
      status: (currentUser?.status || "").trim(),
      pronouns: (currentUser?.pronouns || "").trim(),
      country: (currentUser?.country || "").trim(),
      favoriteGenre: (currentUser?.favoriteGenre || "").trim(),
      bio: (currentUser?.bio || "").trim(),
      website: (currentUser?.website || "").trim(),
    };
  }

  function isProfileViewDirty() {
    return (
      pvDraft.profilePic !== pvOriginal.profilePic ||
      pvDraft.fullName.trim() !== pvOriginal.fullName.trim() ||
      pvDraft.status.trim() !== pvOriginal.status.trim() ||
      pvDraft.pronouns.trim() !== pvOriginal.pronouns.trim() ||
      pvDraft.country.trim() !== pvOriginal.country.trim() ||
      pvDraft.favoriteGenre.trim() !== pvOriginal.favoriteGenre.trim() ||
      pvDraft.bio.trim() !== pvOriginal.bio.trim() ||
      pvDraft.website.trim() !== pvOriginal.website.trim()
    );
  }

  function hasActiveProfileViewInlineEditor() {
    return Boolean(
      (pvStatusInput && !pvStatusInput.hidden) ||
        (pvNameInput && !pvNameInput.hidden) ||
        (pvPronounsInput && !pvPronounsInput.hidden) ||
        (pvCountryInput && !pvCountryInput.hidden) ||
        (pvGenresInput && !pvGenresInput.hidden) ||
        (pvBioInput && !pvBioInput.hidden) ||
        (pvWebsiteInput && !pvWebsiteInput.hidden)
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
      [profileViewWebsiteLabel, pvWebsiteInput, profileViewWebsiteRow, "website"],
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
    settingsModal?.classList.add("active");
    settingsModal?.setAttribute("aria-hidden", "false");
    setTimeout(() => {
      closeSettingsBtn?.focus();
    }, 40);
  }

  function closeSettingsModal() {
    closeUaMiniModal();
    settingsModal?.classList.remove("active");
    settingsModal?.setAttribute("aria-hidden", "true");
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

  const VALID_PRESENCE_KEYS = new Set(["online", "idle", "dnd", "invisible"]);
  const PRESENCE_META = {
    online: {
      label: "Online",
      dotClass: "status-online",
      svg: '<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="5" fill="#23a55a"/></svg>',
    },
    idle: {
      label: "Idle",
      dotClass: "status-idle",
      svg: '<svg viewBox="0 0 12 12" width="12" height="12"><path d="M6.8 1.1A5 5 0 1 0 10.9 8.2 4.1 4.1 0 0 1 6.8 1.1z" fill="#f0b232"/></svg>',
    },
    dnd: {
      label: "Do Not Disturb",
      dotClass: "status-dnd",
      svg: '<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="5" fill="#f23f43"/><rect x="3" y="5.1" width="6" height="1.8" rx="0.9" fill="#0b0c18"/></svg>',
    },
    invisible: {
      label: "Invisible",
      dotClass: "status-invisible",
      svg: '<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="4" fill="none" stroke="#80848e" stroke-width="2"/></svg>',
    },
  };

  function getUserPresence(userObj = currentUser) {
    const raw = (userObj?.presence || "").trim().toLowerCase();
    return VALID_PRESENCE_KEYS.has(raw) ? raw : "online";
  }

  function isDndActive() {
    return getUserPresence(currentUser) === "dnd";
  }

  function renderPresenceBadge(presenceKey, { editMode = false, forceShow = false } = {}) {
    const key = VALID_PRESENCE_KEYS.has(presenceKey) ? presenceKey : "online";
    const meta = PRESENCE_META[key];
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
      const selected = opt.dataset.presence === key;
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
          fullName: (activeUser.fullName || "").trim(),
          status: (activeUser.status || "").trim(),
          pronouns: (activeUser.pronouns || "").trim(),
          country: (activeUser.country || "").trim(),
          favoriteGenre: (activeUser.favoriteGenre || "").trim(),
          bio: (activeUser.bio || "").trim(),
          website: (activeUser.website || "").trim(),
        };

    profileViewModal?.classList.toggle("is-editing", editing);
    profileViewCard?.classList.toggle("is-editing", editing);

    if (profileViewAvatar) {
      profileViewAvatar.src = dataSource.profilePic || "img/dev.jpg";
    }
    if (pvAvatarOverlay) {
      pvAvatarOverlay.tabIndex = editing ? 0 : -1;
    }

    renderPresenceBadge(getUserPresence(activeUser), {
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
    const isSpotifyPlaying = Boolean(
      (viewingOther || appSettings.shareListeningActivity) &&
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

    // Section 4: Connections (Website + Spotify)
    const rawSite = (dataSource.website || "").trim();
    const candidateSite = rawSite
      ? /^https?:\/\//i.test(rawSite)
        ? rawSite
        : `https://${rawSite}`
      : "";
    const safeWebsiteHref = parseSafeHttpUrl(candidateSite);
    const displaySite = safeWebsiteHref
      ? safeWebsiteHref.replace(/^https?:\/\//i, "").replace(/\/+$/, "")
      : rawSite;
    const hasSpotifyConnection = Boolean(activeUser.spotifyConnected);

    if (profileViewWebsiteRow && profileViewWebsiteLabel) {
      if (editing) {
        profileViewWebsiteRow.removeAttribute("href");
        profileViewWebsiteRow.removeAttribute("target");
        profileViewWebsiteRow.removeAttribute("rel");
        profileViewWebsiteRow.setAttribute("role", "button");
        profileViewWebsiteRow.tabIndex = 0;
        profileViewWebsiteRow.title = "Click to edit website link";
        profileViewWebsiteLabel.textContent = displaySite || "Add website link";
        profileViewWebsiteLabel.classList.toggle("is-placeholder", !displaySite);
        profileViewWebsiteRow.style.display = "flex";
      } else {
        profileViewWebsiteLabel.classList.remove("is-placeholder");
        profileViewWebsiteRow.removeAttribute("role");
        profileViewWebsiteRow.removeAttribute("tabindex");
        profileViewWebsiteRow.removeAttribute("title");
        if (safeWebsiteHref) {
          profileViewWebsiteRow.href = safeWebsiteHref;
          profileViewWebsiteRow.target = "_blank";
          profileViewWebsiteRow.rel = "noopener noreferrer";
          profileViewWebsiteLabel.textContent = displaySite;
          profileViewWebsiteRow.style.display = "flex";
        } else {
          profileViewWebsiteRow.removeAttribute("href");
          profileViewWebsiteRow.style.display = "none";
        }
      }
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
        editing || safeWebsiteHref || hasSpotifyConnection ? "block" : "none";
    }

    // Apply subtle dividers only between visible info sections & hide wrapper if all empty
    const orderedSections = [
      profileViewBioSection,
      profileViewMemberSection,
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

  async function syncCreatedAtIfMissing() {
    if (!currentUser?.userId || currentUser.createdAt) return;
    try {
      const res = await fetch(
        `/api/auth/profile?userId=${encodeURIComponent(currentUser.userId)}`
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
    profileViewModal?.classList.add("active");
    profileViewModal?.setAttribute("aria-hidden", "false");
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
      openProfileViewModal();
      return;
    }

    profileViewTargetUser = {
      userId: targetId,
      fullName: targetUser.fullName || "Jammer",
      profilePic: targetUser.profilePic || "img/yuss.jpg",
      username: targetUser.username || "",
      pronouns: targetUser.pronouns || "",
      country: targetUser.country || "",
      status: targetUser.status || "",
      presence: targetUser.presence || "online",
      website: targetUser.website || "",
      favoriteGenre: targetUser.favoriteGenre || "",
      bio: targetUser.bio || "",
      spotifyConnected: Boolean(targetUser.spotifyConnected),
      createdAt: targetUser.createdAt || null,
    };
    isProfileViewEditing = false;
    closePresenceMenu();
    exitAllProfileViewInlineEditors({ commit: false });
    populateProfileViewModal();
    profileViewModal?.classList.add("active");
    profileViewModal?.setAttribute("aria-hidden", "false");
    setTimeout(() => closeProfileViewBtn?.focus(), 40);

    try {
      const viewerQuery = currentUser?.userId ? `&viewerId=${encodeURIComponent(currentUser.userId)}` : "";
      const res = await fetch(
        `/api/auth/profile?userId=${encodeURIComponent(targetId)}${viewerQuery}`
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

  closeProfileViewBtn?.addEventListener("click", closeProfileViewModal);
  profileViewModal?.addEventListener("click", (e) => {
    if (e.target === profileViewModal) closeProfileViewModal();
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

  function renderConnectionsWebsiteRow() {
    if (!settingsWebsiteLink || !settingsWebsiteEmpty) return;
    const rawSite = (currentUser?.website || "").trim();
    const candidate = rawSite
      ? /^https?:\/\//i.test(rawSite)
        ? rawSite
        : `https://${rawSite}`
      : "";
    const safeUrl = parseSafeHttpUrl(candidate);
    if (safeUrl) {
      settingsWebsiteLink.href = safeUrl;
      settingsWebsiteLink.textContent = safeUrl;
      settingsWebsiteLink.style.display = "inline-block";
      settingsWebsiteEmpty.style.display = "none";
    } else {
      settingsWebsiteLink.removeAttribute("href");
      settingsWebsiteLink.textContent = "";
      settingsWebsiteLink.style.display = "none";
      settingsWebsiteEmpty.style.display = "block";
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

    if (settingMsgSound) settingMsgSound.checked = Boolean(appSettings.newMessageSound);
    if (settingCallSound) settingCallSound.checked = Boolean(appSettings.incomingCallSound);
    if (settingMuteSounds) settingMuteSounds.checked = Boolean(appSettings.muteAllSounds);
    if (settingUnreadBadge) settingUnreadBadge.checked = Boolean(appSettings.unreadBadgeEnabled);
    if (settingEmailNotifs) settingEmailNotifs.checked = Boolean(appSettings.emailNotifications);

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
  }

  function applyLivePreferences() {
    const blurPx = Math.min(36, Math.max(12, Number(appSettings.glassBlurPx) || 28));
    document.documentElement.style.setProperty("--glass-blur", `${blurPx}px`);
    document.body.classList.toggle("compact-chat", Boolean(appSettings.compactChatMode));
    document.body.classList.toggle("reduced-motion", Boolean(appSettings.reducedMotion));
    document.body.classList.toggle("high-contrast-text", Boolean(appSettings.highContrastText));
    document.body.classList.toggle("unread-badges-disabled", !appSettings.unreadBadgeEnabled);
    document.body.dataset.textSize = appSettings.textSize || "default";
    document.documentElement.lang = appSettings.language || "en";

    syncSettingsControls();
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
    } else if (key === "voice") {
      populateMediaDevices();
    } else if (key === "connections") {
      renderSpotifyAccountCard();
      renderConnectionsWebsiteRow();
    }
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

  closeSettingsBtn?.addEventListener("click", closeSettingsModal);
  settingsModal?.addEventListener("click", (e) => {
    if (e.target === settingsModal) closeSettingsModal();
  });

  settingsNavItems.forEach((btn) => {
    btn.addEventListener("click", () => {
      switchSettingsTab(btn.dataset.tab);
    });
  });

  settingsSearchInput?.addEventListener("input", () => {
    filterSettingsSidebar(settingsSearchInput.value);
  });

  settingsEditProfileBtn?.addEventListener("click", () => {
    closeSettingsModal();
    openProfileViewModal(true);
  });

  settingsWebsiteEditBtn?.addEventListener("click", () => {
    openUaMiniModal("website");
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

  document.querySelectorAll(".notif-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      btn.classList.remove("has-unread");
    });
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
        const res = await fetch("/api/auth/password", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userId: currentUser.userId,
            currentPassword,
            newPassword,
          }),
        });
        const data = await res.json().catch(() => ({}));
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
      const result = await savePartialProfileToBackend(patch);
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
      const nextPresence = (opt.dataset.presence || "").trim().toLowerCase();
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
                presence: result.user.presence || nextPresence,
              };
              localStorage.setItem("jamming_user", JSON.stringify(currentUser));
              renderPresenceBadge(getUserPresence(currentUser), { editMode: isProfileViewEditing });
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
  bindProfileViewInlineField(profileViewWebsiteRow, profileViewWebsiteLabel, pvWebsiteInput, "website", {
    pillEl: profileViewWebsiteRow,
  });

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

    const rawSite = (pvDraft.website || "").trim();
    let cleanWebsite = "";
    if (rawSite) {
      const candidate = /^https?:\/\//i.test(rawSite) ? rawSite : `https://${rawSite}`;
      if (!parseSafeHttpUrl(candidate)) {
        if (pvErrorMsg) pvErrorMsg.textContent = "Please enter a valid http/https website URL.";
        profileViewWebsiteRow?.click();
        return;
      }
      cleanWebsite = candidate.slice(0, 200);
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
      website: cleanWebsite,
      profilePic: pvDraft.profilePic || "img/dev.jpg",
    };

    pvSaveBtn.disabled = true;
    try {
      await presenceSaveQueue.catch(() => {});
      const res = await fetch("/api/auth/profile", {
        method: "PUT",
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
      const res = await fetch("/api/account/delete", {
        method: "DELETE",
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

      localStorage.clear();
      sessionStorage.clear();
      currentUser = null;
      createModal?.classList.remove("active");
      joinModal?.classList.remove("active");
      if (existingRoomsList) existingRoomsList.innerHTML = "";
      if (existingRoomsWrapper) existingRoomsWrapper.style.display = "none";
      authForms.login?.reset();
      authForms.register?.reset();
      returnToLoginView();
      loginSection?.classList.add("active");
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
    if (!spotifyErrorMsg) return;
    spotifyErrorMsg.textContent = spotifyErrorText;
    spotifyErrorMsg.classList.toggle("show", Boolean(spotifyErrorText));
    spotifyErrorMsg.style.display = spotifyErrorText ? "block" : "none";
  }

  function renderSpotifyPresenceIndicators() {
    const myLabel =
      appSettings.shareListeningActivity && currentUser?.spotifyConnected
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
    const isConnected = Boolean(currentUser?.spotifyConnected);

    if (spotifyStatusBadge) {
      spotifyStatusBadge.textContent = isConnected ? "Connected" : "Not Connected";
      spotifyStatusBadge.classList.toggle("connected", isConnected);
    }

    if (connectSpotifyBtn && connectSpotifyBtn.tagName === "A") {
      connectSpotifyBtn.href = currentUser?.userId
        ? `/auth/spotify?userId=${encodeURIComponent(currentUser.userId)}`
        : "#";
    }

    if (spotifyDisconnectedView) {
      spotifyDisconnectedView.style.display = isConnected ? "none" : "flex";
    }
    if (spotifyConnectedView) {
      spotifyConnectedView.style.display = isConnected ? "flex" : "none";
      spotifyConnectedView.classList.toggle("active", isConnected);
    }

    setSpotifyError(spotifyErrorText);
    if (!isConnected) return;

    const isPlaying = Boolean(currentSpotifyTrack?.isPlaying && currentSpotifyTrack?.title);
    if (spotifyNowPlayingCard) {
      spotifyNowPlayingCard.classList.toggle("is-playing", isPlaying);
    }

    const labelEl = spotifyNowPlayingCard?.querySelector(".spotify-listening-label");
    if (labelEl) {
      labelEl.textContent = isPlaying ? "Currently Listening" : "Playback Idle";
    }

    if (isPlaying) {
      if (spotifySongLink) {
        spotifySongLink.textContent = currentSpotifyTrack.title;
        spotifySongLink.href = currentSpotifyTrack.songUrl || "https://open.spotify.com";
        spotifySongLink.target = "_blank";
        spotifySongLink.rel = "noopener noreferrer";
      }
      if (spotifyTrackArtist) {
        spotifyTrackArtist.textContent = currentSpotifyTrack.artist || "Spotify";
      }
      if (spotifyAlbumArt && currentSpotifyTrack.albumArt) {
        spotifyAlbumArt.src = currentSpotifyTrack.albumArt;
        spotifyAlbumArt.alt = `${currentSpotifyTrack.title} album art`;
        spotifyAlbumArt.style.display = "block";
        spotifyAlbumArt.classList.add("visible");
        if (spotifyArtPlaceholder) spotifyArtPlaceholder.style.display = "none";
      } else {
        if (spotifyAlbumArt) {
          spotifyAlbumArt.removeAttribute("src");
          spotifyAlbumArt.style.display = "none";
          spotifyAlbumArt.classList.remove("visible");
        }
        if (spotifyArtPlaceholder) spotifyArtPlaceholder.style.display = "flex";
      }
    } else {
      if (spotifySongLink) {
        spotifySongLink.textContent = "Not playing anything right now";
        spotifySongLink.href = "#";
        spotifySongLink.removeAttribute("target");
      }
      if (spotifyTrackArtist) {
        spotifyTrackArtist.textContent = "Play a song on Spotify to show live activity";
      }
      if (spotifyAlbumArt) {
        spotifyAlbumArt.removeAttribute("src");
        spotifyAlbumArt.style.display = "none";
        spotifyAlbumArt.classList.remove("visible");
      }
      if (spotifyArtPlaceholder) spotifyArtPlaceholder.style.display = "flex";
    }
  }

  function emitSpotifyStatusToRoom() {
    if (!activeRoomCode || !currentUser?.userId) return;
    socket.emit("spotify-now-playing", {
      roomCode: activeRoomCode,
      userId: currentUser.userId,
      track:
        appSettings.shareListeningActivity &&
        currentUser.spotifyConnected &&
        currentSpotifyTrack?.isPlaying
          ? currentSpotifyTrack
          : null,
    });
  }

  async function fetchSpotifyNowPlaying() {
    if (!currentUser?.userId || !currentUser?.spotifyConnected) {
      currentSpotifyTrack = null;
      stopSpotifyPolling();
      renderSpotifyAccountCard();
      renderSpotifyPresenceIndicators();
      return;
    }

    try {
      const res = await fetch(
        `/api/spotify/now-playing?userId=${encodeURIComponent(currentUser.userId)}`
      );
      const data = await res.json().catch(() => null);
      if (!currentUser?.userId || !data) return;

      if (data.connected === false) {
        currentUser = { ...currentUser, spotifyConnected: false };
        localStorage.setItem("jamming_user", JSON.stringify(currentUser));
        currentSpotifyTrack = null;
        stopSpotifyPolling();
        setSpotifyError(data.error || "");
      } else {
        currentSpotifyTrack = data;
        setSpotifyError(data.error || "");
      }
    } catch (_) {
      // Keep last known playback indicator on transient network hiccups
    }

    renderSpotifyAccountCard();
    renderSpotifyPresenceIndicators();
    emitSpotifyStatusToRoom();
  }

  function stopSpotifyPolling() {
    clearInterval(spotifyPollTimer);
    spotifyPollTimer = null;
  }

  function startSpotifyPolling(immediate = true) {
    stopSpotifyPolling();
    if (!currentUser?.userId || !currentUser?.spotifyConnected) return;
    if (document.visibilityState === "visible") {
      if (immediate) fetchSpotifyNowPlaying();
      spotifyPollTimer = setInterval(() => {
        if (
          currentUser?.userId &&
          currentUser?.spotifyConnected &&
          document.visibilityState === "visible"
        ) {
          fetchSpotifyNowPlaying();
        }
      }, SPOTIFY_POLL_INTERVAL_MS);
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (currentUser?.userId && currentUser?.spotifyConnected) {
        startSpotifyPolling(true);
      }
    } else {
      stopSpotifyPolling();
    }
  });

  connectSpotifyBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    if (!currentUser?.userId) return;
    setSpotifyError("");
    window.location.href = `/auth/spotify?userId=${encodeURIComponent(currentUser.userId)}`;
  });

  spotifySongLink?.addEventListener("click", (e) => {
    const href = spotifySongLink.getAttribute("href");
    if (!href || href === "#") e.preventDefault();
  });

  disconnectSpotifyBtn?.addEventListener("click", async () => {
    if (!currentUser?.userId) return;
    disconnectSpotifyBtn.disabled = true;
    try {
      const res = await fetch("/api/spotify/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: currentUser.userId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSpotifyError(data?.error || "Could not disconnect Spotify.");
        return;
      }

      stopSpotifyPolling();
      currentSpotifyTrack = null;
      setSpotifyError("");
      currentUser = data.user
        ? { ...currentUser, ...data.user, spotifyConnected: false }
        : { ...currentUser, spotifyConnected: false };
      localStorage.setItem("jamming_user", JSON.stringify(currentUser));
      renderSpotifyAccountCard();
      renderSpotifyPresenceIndicators();
      emitSpotifyStatusToRoom();
    } catch (_) {
      setSpotifyError("Server unreachable while disconnecting Spotify.");
    } finally {
      disconnectSpotifyBtn.disabled = false;
    }
  });

  function mapSpotifyCallbackError(code) {
    const map = {
      not_configured: "Spotify OAuth credentials are not configured on the server.",
      access_denied: "Spotify authorization was cancelled.",
      invalid_state: "Spotify sign-in verification expired. Please try again.",
      missing_params: "Spotify authorization returned incomplete parameters.",
      token_exchange_failed: "Could not complete Spotify token exchange.",
      oauth_failed: "Spotify sign-in failed. Please try again.",
      user_not_found: "Account session not found. Please log in again.",
    };
    return map[code] || `Spotify connection error: ${code}`;
  }

  (function initSpotifyFromSessionAndQuery() {
    const url = new URL(window.location.href);
    const spotifyStatus = url.searchParams.get("spotify");
    const spotifyErr = url.searchParams.get("spotify_error");
    let openAfterCallback = false;

    if (spotifyStatus || spotifyErr) {
      url.searchParams.delete("spotify");
      url.searchParams.delete("spotify_error");
      const cleaned = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : "") + url.hash;
      window.history.replaceState({}, "", cleaned);

      if (spotifyStatus === "connected" && currentUser) {
        currentUser = { ...currentUser, spotifyConnected: true };
        localStorage.setItem("jamming_user", JSON.stringify(currentUser));
        setSpotifyError("");
        openAfterCallback = true;
      } else if (spotifyErr) {
        setSpotifyError(mapSpotifyCallbackError(spotifyErr));
        if (currentUser) openAfterCallback = true;
      }
    }

    renderSpotifyAccountCard();
    renderSpotifyPresenceIndicators();
    if (currentUser?.spotifyConnected) {
      startSpotifyPolling(true);
    }
    if (openAfterCallback) {
      openAccountSettingsModal("name", "connections");
    }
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
        closeSettingsModal();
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
        closeProfileViewModal();
      }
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
      renderSpotifyPresenceIndicators();
      closeDeleteConfirmModal();
      closeHelpModal();
      closeSettingsModal();
      closeProfileViewModal();
      resetRoomView();
      socket.emit("unregister-user");
      localStorage.removeItem("jamming_user");
      currentUser = null;
      renderNotificationsPopup();
      document.querySelectorAll(".notif-btn").forEach((b) => b.classList.remove("has-unread"));
      createModal?.classList.remove("active");
      joinModal?.classList.remove("active");
      if (existingRoomsList) existingRoomsList.innerHTML = "";
      if (existingRoomsWrapper) existingRoomsWrapper.style.display = "none";
      loginSection?.classList.add("active");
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
        const res = await fetch("/api/auth/forgot-password", {
          method: "POST",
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
      } else {
        const code = forgotCodeInput?.value.trim() || "";
        const newPassword = forgotNewPasswordInput?.value || "";
        const res = await fetch("/api/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier, code, newPassword }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return showAuthError(data.error || "Could not reset password.");

        resetForgotFlow();
        forgotForm?.classList.remove("active");
        completeAuth(data.user || data);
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
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier, password }),
      });
      const data = await res.json();
      if (!res.ok) return showAuthError(data.error || "Sign in failed.");
      completeAuth(data);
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
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName, identifier, password, profilePic: selectedAvatar }),
      });
      const data = await res.json();
      if (!res.ok) return showAuthError(data.error || "Could not create account.");
      completeAuth(data);
    } catch (_) {
      showAuthError("Server unreachable. Check if backend is running.");
    }
  });

  document.querySelectorAll(".social-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const provider = btn.dataset.provider;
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
  function updateParticipantsBar(room) {
    if (!room || !Array.isArray(room.participants)) return;
    const me =
      room.participants.find((p) => p.userId === currentUser?.userId) ||
      currentUser;
    const partner = room.participants.find((p) => p.userId !== currentUser?.userId);

    partnerUserId = partner?.userId || null;
    partnerProfileData = partner ? { ...partner } : null;
    if (!partner) {
      partnerSocketId = null;
      isPartnerMicMuted = true;
    }
    remoteCallTile?.classList.toggle("has-partner", Boolean(partner?.userId));

    if (me) {
      if (p1Name) p1Name.textContent = me.fullName || "You";
      if (p1Avatar) p1Avatar.src = me.profilePic || "img/dev.jpg";
      if (cinemaLocalAvatar) cinemaLocalAvatar.src = me.profilePic || "img/dev.jpg";
    }

    if (partner) {
      const partnerLabel = partner.fullName || "Partner";
      const partnerAvatarSrc = partner.profilePic || "img/yuss.jpg";
      if (p2Name) p2Name.textContent = partnerLabel;
      if (p2Avatar) {
        p2Avatar.src = partnerAvatarSrc;
        p2Avatar.style.opacity = "1";
      }
      if (cinemaRemoteAvatar) cinemaRemoteAvatar.src = partnerAvatarSrc;
    } else {
      if (p2Name) p2Name.textContent = "Waiting...";
      if (p2Avatar) {
        p2Avatar.src = "img/yuss.jpg";
        p2Avatar.style.opacity = "0.35";
      }
      if (cinemaRemoteAvatar) cinemaRemoteAvatar.src = "img/yuss.jpg";
    }

    updateCallUI();

    if (hasLocalCallActive() && partnerUserId && !peerConnection) {
      maybeInitiatePeerOffer();
    }
  }

  async function enterRoom(room) {
    endCall(false);
    activeRoomCode = room.roomCode;
    if (displayRoomCode) displayRoomCode.textContent = activeRoomCode;

    createModal?.classList.remove("active");
    joinModal?.classList.remove("active");
    if (section1) section1.style.display = "none";
    if (section2) section2.style.display = "block";
    syncChatTopOffset();
    if (messagesContainer) messagesContainer.innerHTML = "";
    if (typingIndicator) typingIndicator.textContent = "";
    if (searchInput) searchInput.value = "";
    renderedMessageIds.clear();
    pendingSyncState = null;
    currentMediaUrl = "";
    clearReplyTarget();
    destroyActivePlayer();

    updateParticipantsBar(room);

    // Load saved message history before joining live stream to keep chronological order
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(activeRoomCode)}/messages`);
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
      currentMediaUrl = cleanMediaUrl;
      if (searchInput) searchInput.value = cleanMediaUrl;
      const playbackState = room.playback ? makePlaybackSnapshot(room.playback) : null;
      loadMediaEmbed(cleanMediaUrl, false, playbackState);
    }
  }

  socket.on("connect", () => {
    if (currentUser?.userId) {
      socket.emit("register-user", { userId: currentUser.userId });
      syncCurrentUserFromServer();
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
    localStorage.setItem("jamming_user", JSON.stringify(currentUser));
    renderNotificationsPopup();
    document.querySelectorAll(".notif-btn").forEach((btn) => btn.classList.add("has-unread"));
    if (!isDndActive() && appSettings.newMessageSound && !appSettings.muteAllSounds) {
      playNotificationSound("message");
    }
    if (profileViewModal?.classList.contains("active") && profileViewTargetUser?.userId === request.fromUserId) {
      updateProfileFriendButton();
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
  });

  socket.on("room-closed", ({ roomCode }) => {
    if (activeRoomCode && roomCode === activeRoomCode) {
      resetRoomView(false);
    }
  });

  let copyRoomCodeTimer = null;
  activeRoomBadge?.addEventListener("click", () => {
    if (!activeRoomCode) return;
    navigator.clipboard?.writeText(activeRoomCode).catch?.(() => {});
    if (displayRoomCode) displayRoomCode.textContent = "COPIED!";
    clearTimeout(copyRoomCodeTimer);
    copyRoomCodeTimer = setTimeout(() => {
      if (displayRoomCode) displayRoomCode.textContent = activeRoomCode || "------";
    }, 1000);
  });

  async function fetchExistingRooms() {
    if (!currentUser?.userId || !existingRoomsWrapper || !existingRoomsList) return;
    try {
      const res = await fetch(`/api/rooms/mine/${encodeURIComponent(currentUser.userId)}`);
      if (!res.ok) return;
      const rooms = await res.json();
      if (!Array.isArray(rooms) || rooms.length === 0) {
        existingRoomsWrapper.style.display = "none";
        return;
      }
      existingRoomsWrapper.style.display = "block";
      existingRoomsList.innerHTML = rooms
        .map(
          (r) => `
          <div class="existing-room-item">
            <div class="existing-room-info">
              <span class="existing-room-code">${escapeHtml(r.roomCode)}</span>
            </div>
            <div class="existing-room-actions">
              <button type="button" class="rejoin-room-btn" data-code="${escapeHtml(r.roomCode)}">Rejoin</button>
              <button type="button" class="delete-room-btn" data-code="${escapeHtml(r.roomCode)}" title="Delete Room">&times;</button>
            </div>
          </div>`
        )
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
              { method: "DELETE" }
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
    fetchExistingRooms();
    createModal?.classList.add("active");
  });

  closeCreateBtn?.addEventListener("click", () => {
    createModal?.classList.remove("active");
  });

  async function createRoomWithType(roomType) {
    if (!currentUser || isCreatingRoom) return;
    isCreatingRoom = true;
    if (createErrorMsg) createErrorMsg.textContent = "";
    roomTypeCards.forEach((c) => {
      c.disabled = true;
    });
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: currentUser.userId,
          fullName: currentUser.fullName,
          profilePic: currentUser.profilePic,
          roomType: roomType === "permanent" ? "permanent" : "temporary",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (createErrorMsg) createErrorMsg.textContent = data.error || "Unable to create room.";
        return;
      }
      await enterRoom(data);
      emitSpotifyStatusToRoom();
    } catch (_) {
      if (createErrorMsg) createErrorMsg.textContent = "Server unreachable. Please try again.";
    } finally {
      isCreatingRoom = false;
      roomTypeCards.forEach((c) => {
        c.disabled = false;
      });
    }
  }

  roomTypeCards.forEach((card) => {
    card.addEventListener("click", () => {
      if (isCreatingRoom) return;
      roomTypeCards.forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      createRoomWithType(card.dataset.type || "temporary");
    });
  });

  // Join Room Keypad & Direct Keyboard/Paste Input
  function sanitizeRoomCode(raw) {
    return String(raw || "").replace(/\D/g, "").slice(0, 6);
  }

  function updateCodeDisplay() {
    if (!codeDisplay) return;
    codeDisplay.value = enteredCode;
  }

  function applyPastedRoomCode(rawText, mergeSelection = false) {
    const digits = String(rawText || "").replace(/\D/g, "");
    if (!digits) return false;
    if (digits.length >= 6 || !mergeSelection || !codeDisplay) {
      enteredCode = digits.slice(0, 6);
    } else {
      const start = codeDisplay.selectionStart ?? enteredCode.length;
      const end = codeDisplay.selectionEnd ?? enteredCode.length;
      enteredCode = sanitizeRoomCode(enteredCode.slice(0, start) + digits + enteredCode.slice(end));
    }
    updateCodeDisplay();
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    return true;
  }

  async function joinRoomByCode(code, errorEl = joinErrorMsg) {
    if (!currentUser) return;
    if (errorEl) errorEl.textContent = "";
    if (joinSubmitBtn) joinSubmitBtn.disabled = true;
    try {
      const res = await fetch("/api/rooms/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomCode: code,
          userId: currentUser.userId,
          fullName: currentUser.fullName,
          profilePic: currentUser.profilePic,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (errorEl) errorEl.textContent = data.error || "Unable to join room.";
        return;
      }
      await enterRoom(data);
      emitSpotifyStatusToRoom();
    } catch (_) {
      if (errorEl) errorEl.textContent = "Server unreachable. Please try again.";
    } finally {
      if (joinSubmitBtn) joinSubmitBtn.disabled = false;
    }
  }

  openJoinModalBtn?.addEventListener("click", () => {
    if (!currentUser) return loginSection?.classList.add("active");
    enteredCode = "";
    updateCodeDisplay();
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    joinModal?.classList.add("active");
    setTimeout(() => codeDisplay?.focus(), 50);
  });

  closeJoinBtn?.addEventListener("click", () => {
    joinModal?.classList.remove("active");
  });

  codeDisplay?.addEventListener("input", () => {
    const clean = sanitizeRoomCode(codeDisplay.value);
    enteredCode = clean;
    if (codeDisplay.value !== clean) {
      codeDisplay.value = clean;
    }
    if (joinErrorMsg) joinErrorMsg.textContent = "";
  });

  codeDisplay?.addEventListener("paste", (e) => {
    e.preventDefault();
    const pasted = (e.clipboardData || window.clipboardData)?.getData("text") || "";
    applyPastedRoomCode(pasted, true);
  });

  codeDisplay?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      joinSubmitBtn?.click();
    } else if (e.key === "Escape") {
      joinModal?.classList.remove("active");
    }
  });

  document.addEventListener("keydown", (e) => {
    if (!joinModal?.classList.contains("active")) return;
    if (e.target === codeDisplay || document.activeElement === codeDisplay) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      if (enteredCode.length < 6) {
        enteredCode += e.key;
        updateCodeDisplay();
      }
      if (joinErrorMsg) joinErrorMsg.textContent = "";
      codeDisplay?.focus();
    } else if (e.key === "Backspace") {
      e.preventDefault();
      enteredCode = enteredCode.slice(0, -1);
      updateCodeDisplay();
      if (joinErrorMsg) joinErrorMsg.textContent = "";
      codeDisplay?.focus();
    } else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      joinSubmitBtn?.click();
    } else if (e.key === "Escape") {
      joinModal?.classList.remove("active");
    }
  });

  document.addEventListener("paste", (e) => {
    if (!joinModal?.classList.contains("active")) return;
    if (e.target === codeDisplay || document.activeElement === codeDisplay) return;
    const pasted = (e.clipboardData || window.clipboardData)?.getData("text") || "";
    if (applyPastedRoomCode(pasted, false)) {
      e.preventDefault();
      codeDisplay?.focus();
    }
  });

  numBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (enteredCode.length >= 6) return;
      enteredCode += btn.dataset.num || btn.textContent.trim();
      updateCodeDisplay();
      if (joinErrorMsg) joinErrorMsg.textContent = "";
      codeDisplay?.focus();
    });
  });

  clearBtn?.addEventListener("click", () => {
    enteredCode = "";
    updateCodeDisplay();
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    codeDisplay?.focus();
  });

  backspaceBtn?.addEventListener("click", () => {
    enteredCode = enteredCode.slice(0, -1);
    updateCodeDisplay();
    if (joinErrorMsg) joinErrorMsg.textContent = "";
    codeDisplay?.focus();
  });

  joinSubmitBtn?.addEventListener("click", () => {
    const code = sanitizeRoomCode(codeDisplay?.value || enteredCode);
    enteredCode = code;
    if (code.length !== 6) {
      if (joinErrorMsg) joinErrorMsg.textContent = "Enter a 6-digit room code.";
      codeDisplay?.focus();
      return;
    }
    joinRoomByCode(code, joinErrorMsg);
  });

  leaveRoomBtn?.addEventListener("click", () => {
    partnerSpotifyTrack = null;
    renderSpotifyPresenceIndicators();
    resetRoomView(true);
  });

  socket.on("room-updated", (room) => {
    if (!activeRoomCode || room?.roomCode !== activeRoomCode) return;
    updateParticipantsBar(room);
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
      const res = await fetch(`/api/gifs?q=${encodeURIComponent(query)}`);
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

    const row = document.createElement("div");
    row.className = `msg-row ${isMine ? "mine" : "theirs"}`;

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

    messagesContainer.appendChild(row);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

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
      if (!dndActive && appSettings.unreadBadgeEnabled) {
        document.querySelectorAll(".notif-btn").forEach((btn) => btn.classList.add("has-unread"));
      }
    }
  });

  socket.on("user-typing", ({ senderName }) => {
    if (typingIndicator) typingIndicator.textContent = `${senderName || "Someone"} is typing...`;
  });

  socket.on("user-stop-typing", () => {
    if (typingIndicator) typingIndicator.textContent = "";
  });

  // =========================================================================
  // 5. UNIVERSAL VIDEO EMBED & REAL-TIME SYNC
  // =========================================================================
  function parseMediaUrl(rawUrl) {
    let url = String(rawUrl || "").trim();
    if (!url) return null;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;

    const ytMatch = url.match(
      /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtube-nocookie\.com\/embed\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/
    );
    if (ytMatch) {
      return {
        platform: "YOUTUBE",
        id: ytMatch[1],
        embedUrl: `https://www.youtube.com/embed/${ytMatch[1]}?enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}&autoplay=1&rel=0`,
        url,
      };
    }

    const vimeoMatch = url.match(/vimeo\.com\/(?:.*\/)?(\d+)/);
    if (vimeoMatch) {
      return {
        platform: "VIMEO",
        id: vimeoMatch[1],
        embedUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}?autoplay=1`,
        url,
      };
    }

    const dmMatch = url.match(/(?:dailymotion\.com\/video\/|dai\.ly\/)([a-zA-Z0-9]+)/);
    if (dmMatch) {
      return {
        platform: "DAILYMOTION",
        embedUrl: `https://www.dailymotion.com/embed/video/${dmMatch[1]}?autoplay=1`,
        url,
      };
    }

    const twitchVod = url.match(/twitch\.tv\/videos\/(\d+)/);
    if (twitchVod) {
      return {
        platform: "TWITCH",
        embedUrl: `https://player.twitch.tv/?video=${twitchVod[1]}&parent=${window.location.hostname}`,
        url,
      };
    }

    const twitchMatch = url.match(/twitch\.tv\/([a-zA-Z0-9_]+)/);
    if (twitchMatch) {
      return {
        platform: "TWITCH",
        embedUrl: `https://player.twitch.tv/?channel=${twitchMatch[1]}&parent=${window.location.hostname}`,
        url,
      };
    }

    const driveMatch = url.match(/(?:drive\.google\.com\/file\/d\/|drive\.google\.com\/open\?id=)([a-zA-Z0-9_-]+)/);
    if (driveMatch) {
      return {
        platform: "DRIVE",
        embedUrl: `https://drive.google.com/file/d/${driveMatch[1]}/preview`,
        url,
      };
    }

    if (url.includes("soundcloud.com/")) {
      return {
        platform: "SOUNDCLOUD",
        embedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}&auto_play=true`,
        url,
      };
    }

    if (/\.m3u8(\?.*)?$/i.test(url)) {
      return { platform: "HLS", embedUrl: url, url };
    }

    if (/\.(mp4|webm|ogg|mp3|wav)(\?.*)?$/i.test(url)) {
      return { platform: "DIRECT", embedUrl: url, url };
    }

    // Any other URL will be resolved through /api/media/resolve
    return { platform: "RESOLVE", url };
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

  function updateTimelineUI(cur, dur) {
    if (Number.isFinite(dur) && dur > 0) lastKnownDuration = dur;
    if (timeDisplay) timeDisplay.textContent = `${formatSeconds(cur)} / ${formatSeconds(dur)}`;
    if (timelineSlider && !isDraggingTimeline && Number.isFinite(dur) && dur > 0) {
      timelineSlider.value = Math.min(100, Math.max(0, (cur / dur) * 100));
    }
  }

  function emitSync(action, currentTime) {
    if (consumeRemoteExpectation(action, currentTime)) return;
    if (isRemoteSync || !activeRoomCode) return;
    const safeTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : undefined;
    socket.emit("sync-video", { roomCode: activeRoomCode, action, currentTime: safeTime });
  }

  function teardownCurrentPlayer() {
    clearInterval(playerPollTimer);
    clearRemoteSyncLocks();
    ytPlayerReady = false;
    vimeoPlayerReady = false;
    scPlayerReady = false;
    htmlVideoReady = false;
    wasMutedForAutoplay = false;
    lastKnownDuration = 0;
    lastPolledYouTubeTime = null;
    lastKnownScPosSec = null;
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
    activePlayer = null;
    activePlatform = null;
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
    teardownCurrentPlayer();
    currentMediaUrl = "";
    if (videoStage) {
      videoStage.innerHTML = `<p class="video-placeholder">Paste any video or stream link above & press Enter</p>`;
    }
    setSyncBadgeState("SYNC");
    setPlayPauseIcon(false);
    if (timeDisplay) timeDisplay.textContent = "00:00 / 00:00";
    if (timelineSlider) timelineSlider.value = 0;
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
    const seekThreshold = forceSeek ? 0.35 : targetAction === "play" ? 1.25 : 0.35;
    await applyRemoteSync({ action: targetAction, currentTime: liveTime, seekThreshold });
  }

  async function loadMediaEmbed(rawUrl, broadcast = true, playbackState = null) {
    let parsed = parseMediaUrl(rawUrl);
    if (!parsed || !videoStage) return;

    const cleanRawUrl = String(rawUrl || "").trim();
    currentMediaUrl = cleanRawUrl;
    const seq = ++mediaLoadSeq;
    pendingSyncState = playbackState ? { ...playbackState } : null;
    teardownCurrentPlayer();

    if (broadcast && activeRoomCode && cleanRawUrl) {
      socket.emit("sync-video", {
        roomCode: activeRoomCode,
        action: "load",
        url: cleanRawUrl,
      });
    }

    // Resolve arbitrary links via backend API
    if (parsed.platform === "RESOLVE") {
      setSyncBadgeState("LOADING...");
      videoStage.innerHTML = `<p class="video-placeholder">Resolving link...</p>`;
      try {
        const res = await fetch("/api/media/resolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: parsed.url }),
        });
        if (seq !== mediaLoadSeq) return;
        const resolved = await res.json();
        if (!res.ok) throw new Error(resolved.error || "Failed to resolve");

        const reParsed = resolved.resolvedUrl ? parseMediaUrl(resolved.resolvedUrl) : null;
        if (reParsed && reParsed.platform !== "RESOLVE") {
          parsed = reParsed;
        } else if (resolved.type === "hls") {
          parsed = { platform: "HLS", embedUrl: resolved.url, url: parsed.url };
        } else if (resolved.type === "direct") {
          parsed = { platform: "DIRECT", embedUrl: resolved.url, url: parsed.url };
        } else {
          parsed = { platform: resolved.platform || "WEB", embedUrl: resolved.url, url: parsed.url };
        }
      } catch (_) {
        if (seq !== mediaLoadSeq) return;
        parsed = { platform: "WEB", embedUrl: parsed.url, url: parsed.url };
      }
    }

    let ytApiAvailable = false;
    if (parsed.platform === "YOUTUBE") {
      ytApiAvailable = await waitForYouTubePlayer();
      if (seq !== mediaLoadSeq) return;
    }

    activePlatform = parsed.platform;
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
    } else if (parsed.platform === "HLS" || parsed.platform === "DIRECT") {
      const video = document.createElement("video");
      video.className = "active-player";
      video.controls = true;
      video.autoplay = shouldAutoPlay;
      video.playsInline = true;
      video.style.width = "100%";
      video.style.height = "100%";
      videoStage.appendChild(video);
      activePlayer = video;

      if (parsed.platform === "HLS" && window.Hls?.isSupported()) {
        const hls = new Hls();
        hls.loadSource(parsed.embedUrl);
        hls.attachMedia(video);
        video._hls = hls;
      } else {
        video.src = parsed.embedUrl;
      }

      video.addEventListener(
        "loadedmetadata",
        () => {
          if (seq !== mediaLoadSeq || activePlayer !== video) return;
          htmlVideoReady = true;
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
      video.addEventListener("timeupdate", () => {
        if (seq !== mediaLoadSeq || activePlayer !== video) return;
        updateTimelineUI(video.currentTime, video.duration);
      });
    } else {
      const iframe = document.createElement("iframe");
      iframe.src = sanitizeSafeUrl(parsed.embedUrl) || sanitizeSafeUrl(parsed.url);
      iframe.allow = "autoplay; fullscreen; picture-in-picture";
      iframe.allowFullscreen = true;
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      iframe.style.border = "0";
      videoStage.appendChild(iframe);
      activePlayer = iframe;
    }
  }

  // --- SEARCH BAR, PLAY/PAUSE & TIMELINE CONTROLS ---
  searchBtn?.addEventListener("click", () => {
    const val = searchInput?.value.trim();
    if (val) loadMediaEmbed(val, true);
  });

  searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const val = searchInput.value.trim();
      if (val) loadMediaEmbed(val, true);
    }
  });

  searchInput?.addEventListener("paste", () => {
    setTimeout(() => {
      const val = searchInput?.value.trim();
      if (val) loadMediaEmbed(val, true);
    }, 50);
  });

  clearUrlBtn?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
  });

  playPauseBtn?.addEventListener("click", async () => {
    if (!activePlayer) return;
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
    }
  });

  platformBadge?.addEventListener("click", () => {
    if (!activeRoomCode) return;
    socket.emit("request-video-sync", { roomCode: activeRoomCode });
  });

  timelineSlider?.addEventListener("pointerdown", () => {
    isDraggingTimeline = true;
    if (isSyncBarHidden) clearTimeout(hideSyncBarTimer);
  });
  timelineSlider?.addEventListener("pointerup", () => {
    isDraggingTimeline = false;
    if (isSyncBarHidden && !isMouseInSyncBar) scheduleHideSyncBarPeek(350);
  });
  timelineSlider?.addEventListener("pointercancel", () => {
    isDraggingTimeline = false;
    if (isSyncBarHidden && !isMouseInSyncBar) scheduleHideSyncBarPeek(350);
  });

  timelineSlider?.addEventListener("input", () => {
    if (lastKnownDuration > 0 && timeDisplay) {
      const pct = Number(timelineSlider.value) / 100;
      timeDisplay.textContent = `${formatSeconds(pct * lastKnownDuration)} / ${formatSeconds(lastKnownDuration)}`;
    }
  });

  timelineSlider?.addEventListener("change", async () => {
    isDraggingTimeline = false;
    if (isSyncBarHidden && !isMouseInSyncBar) scheduleHideSyncBarPeek(350);
    if (!activePlayer) return;
    clearRemoteSyncLocks();
    const pct = Number(timelineSlider.value) / 100;
    if (activePlatform === "YOUTUBE" && ytPlayerReady && typeof activePlayer.getDuration === "function") {
      const target = pct * activePlayer.getDuration();
      lastPolledYouTubeTime = target;
      activePlayer.seekTo(target, true);
      emitSync("seek", target);
    } else if (activePlatform === "VIMEO") {
      const dur = await activePlayer.getDuration().catch(() => 0);
      if (dur > 0) {
        const target = pct * dur;
        await activePlayer.setCurrentTime(target).catch(() => {});
        emitSync("seek", target);
      }
    } else if (activePlatform === "SOUNDCLOUD") {
      activePlayer.getDuration((durMs) => {
        const targetMs = pct * durMs;
        lastKnownScPosSec = targetMs / 1000;
        activePlayer.seekTo(targetMs);
        emitSync("seek", lastKnownScPosSec);
      });
    } else if (activePlayer instanceof HTMLVideoElement && activePlayer.duration) {
      activePlayer.currentTime = pct * activePlayer.duration;
    }
  });

  // --- INCOMING PARTNER VIDEO SYNC ---
  socket.on("video-synced", async ({ action, url, currentTime, updatedAt, serverTime } = {}) => {
    if (action === "load" && url) {
      if (searchInput) searchInput.value = url;
      loadMediaEmbed(url, false);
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

    if (!activePlayer || !isActivePlayerReady()) {
      if (action === "play" || action === "pause" || action === "seek") {
        updatePendingSyncState(action, adjustedTime);
      }
      return;
    }

    await applyRemoteSync({ action, currentTime: adjustedTime });
  });

  socket.on("video-state", async ({ roomCode, mediaUrl, playback, forceSeek } = {}) => {
    if (!activeRoomCode || (roomCode && roomCode !== activeRoomCode)) return;

    const cleanUrl = typeof mediaUrl === "string" ? mediaUrl.trim() : "";
    if (!cleanUrl) {
      if (currentMediaUrl) {
        mediaLoadSeq++;
        pendingSyncState = null;
        destroyActivePlayer();
        if (searchInput) searchInput.value = "";
      }
      return;
    }

    const snap = makePlaybackSnapshot(playback);
    if (cleanUrl !== currentMediaUrl || !activePlayer) {
      if (searchInput) searchInput.value = cleanUrl;
      loadMediaEmbed(cleanUrl, false, snap);
      return;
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

  function hasLiveRemoteVideoTrack() {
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
    const hasRemoteStream = Boolean(
      remoteStream && remoteStream.getTracks().some((t) => t.readyState === "live" && !t.muted)
    );
    const partnerActive = partnerInCall || hasRemoteStream;
    const anyCallActive = localActive || partnerActive;
    const localHasVideo = isVideoOn && hasLiveLocalVideoTrack(localStream);
    const remoteHasVideo = hasLiveRemoteVideoTrack();
    const anyHasVideo = localHasVideo || remoteHasVideo;

    roomParticipants?.classList.toggle("call-active", anyCallActive);
    roomParticipants?.classList.toggle("has-any-video", anyHasVideo);
    localCallTile?.classList.toggle("has-video", localHasVideo);
    localCallTile?.classList.toggle("mic-muted", !isMicOn);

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
  }

  function attachRemoteStream(stream) {
    [remoteVideo, cinemaRemoteVideo].forEach((vid) => {
      if (!vid) return;
      if (vid.srcObject !== (stream || null)) {
        vid.srcObject = stream || null;
      }
    });
    syncRemoteAudioSettings();

    if (stream) {
      const playTargets = [remoteVideo, cinemaRemoteVideo].filter(Boolean);
      playTargets.forEach((vid) => {
        const p = vid.play?.();
        if (p && typeof p.catch === "function") {
          p.catch((err) => {
            if (err?.name === "NotAllowedError" && vid === getActiveRemoteAudioElement()) {
              showCallStatus("Partner in call — click anywhere to enable audio", false, 0);
              bindAutoplayUnlock();
            }
          });
        }
      });
    }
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

  function addLocalTracksToPeerConnection(pc) {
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

  async function flushPendingIceCandidates(pc) {
    if (!pc || !pc.remoteDescription || !pc.remoteDescription.type) return;
    while (pendingIceCandidates.length > 0) {
      const candidate = pendingIceCandidates.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        if (!ignoreOffer) console.error("Error adding queued ICE candidate:", err);
      }
    }
  }

  function enqueueRtcSignal(pc, fn) {
    if (!pc) return Promise.resolve();
    const next = (pc._sigQueue || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (!activeRoomCode || pc !== peerConnection || pc.signalingState === "closed") return;
        await fn(pc);
      });
    pc._sigQueue = next;
    return next;
  }

  async function runPendingNegotiation(pc) {
    if (!pendingRenegotiation || !activeRoomCode || pc !== peerConnection) return;
    if (pc.signalingState !== "stable" || makingOffer) return;
    pendingRenegotiation = false;
    await pc.onnegotiationneeded?.();
  }

  function closePeerConnectionOnly() {
    if (peerConnection) {
      peerConnection.onicecandidate = null;
      peerConnection.onnegotiationneeded = null;
      peerConnection.ontrack = null;
      peerConnection.onconnectionstatechange = null;
      peerConnection.oniceconnectionstatechange = null;
      try { peerConnection.close(); } catch (_) {}
      peerConnection = null;
    }
    wasPeerConnected = false;
    makingOffer = false;
    ignoreOffer = false;
    pendingRenegotiation = false;
    pendingIceCandidates = [];
  }

  function ensurePeerConnection() {
    if (peerConnection && peerConnection.signalingState !== "closed") {
      return peerConnection;
    }

    const pc = new RTCPeerConnection(RTC_CONFIG);
    peerConnection = pc;
    makingOffer = false;
    ignoreOffer = false;
    pendingRenegotiation = false;
    pendingIceCandidates = [];

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !activeRoomCode || pc !== peerConnection) return;
      socket.emit("webrtc-ice-candidate", {
        roomCode: activeRoomCode,
        candidate,
        from: currentUser?.userId || "",
        fromSocketId: socket.id,
      });
    };

    pc.onnegotiationneeded = () => {
      return enqueueRtcSignal(pc, async () => {
        if (pc.signalingState !== "stable" || makingOffer) {
          pendingRenegotiation = true;
          return;
        }
        try {
          makingOffer = true;
          const offer = await pc.createOffer();
          if (pc !== peerConnection || pc.signalingState !== "stable") {
            pendingRenegotiation = true;
            return;
          }
          await pc.setLocalDescription(offer);
          socket.emit("webrtc-offer", {
            roomCode: activeRoomCode,
            offer: pc.localDescription,
            from: currentUser?.userId || "",
            fromSocketId: socket.id,
          });
        } catch (err) {
          console.error("WebRTC negotiation error:", err);
        } finally {
          makingOffer = false;
          runPendingNegotiation(pc);
        }
      });
    };

    pc.ontrack = (event) => {
      if (pc !== peerConnection) return;
      const stream = event.streams?.[0];
      if (stream) {
        remoteStream = stream;
      } else if (event.track) {
        if (!remoteStream) remoteStream = new MediaStream();
        if (!remoteStream.getTracks().some((t) => t.id === event.track.id)) {
          remoteStream.addTrack(event.track);
        }
      }
      if (remoteStream) {
        remoteStream.onremovetrack = () => updateCallUI();
      }
      if (event.track) {
        event.track.onunmute = () => {
          partnerInCall = true;
          updateCallUI();
        };
        event.track.onmute = () => updateCallUI();
        event.track.onended = () => updateCallUI();
      }
      if (!event.track?.muted) {
        partnerInCall = true;
      }
      attachRemoteStream(remoteStream);
      updateCallUI();
    };

    pc.onconnectionstatechange = () => {
      if (pc !== peerConnection) return;
      if (pc.connectionState === "connected") {
        wasPeerConnected = true;
      } else if (pc.connectionState === "failed" && hasLocalCallActive() && typeof pc.restartIce === "function") {
        try {
          pc.restartIce();
        } catch (_) {}
      }
    };

    return pc;
  }

  function maybeInitiatePeerOffer() {
    if (!activeRoomCode || !hasLocalCallActive() || !partnerUserId || !localStream) return;
    const pc = ensurePeerConnection();
    addLocalTracksToPeerConnection(pc);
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

      if (peerConnection) {
        peerConnection.getSenders().forEach((sender) => {
          if (sender.track?.kind === kind) {
            try { peerConnection.removeTrack(sender); } catch (_) {}
          }
        });
      }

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
        if (!partnerInCall && (!remoteStream || remoteStream.getTracks().length === 0)) {
          closePeerConnectionOnly();
        }
      }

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
        socket.emit("webrtc-call-start", {
          roomCode: activeRoomCode,
          from: currentUser.userId,
          fromSocketId: socket.id,
        });
      }

      if (partnerUserId || partnerSocketId || partnerInCall || peerConnection) {
        const pc = ensurePeerConnection();
        addLocalTracksToPeerConnection(pc);
      }

      showCallStatus("");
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

  function endCall(emitEnd = true, statusMsg = "") {
    const hadActiveSession = hasLocalCallActive() || partnerInCall || Boolean(peerConnection);
    if (emitEnd && activeRoomCode && currentUser && hadActiveSession) {
      socket.emit("webrtc-call-end", {
        roomCode: activeRoomCode,
        from: currentUser.userId,
        fromSocketId: socket.id,
        reason: "hangup",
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
    openProfileViewModal(false);
  });

  const openPartnerProfile = (e) => {
    if (!partnerUserId) return;
    e.stopPropagation();
    openOtherUserProfileModal(
      partnerProfileData || {
        userId: partnerUserId,
        fullName: p2Name?.textContent?.trim() || "Partner",
        profilePic: p2Avatar?.src || "img/yuss.jpg",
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
    if (userId) partnerUserId = userId;
    isPartnerMicMuted = Boolean(isMicMuted);
    updateCallUI();
  });

  // --- SOCKET.IO WEBRTC SIGNALING LISTENERS ---
  socket.on("webrtc-call-start", ({ from, fromSocketId } = {}) => {
    if (!activeRoomCode) return;
    if (from && from !== currentUser?.userId) {
      partnerUserId = from;
      if (!isDndActive() && appSettings.incomingCallSound && !appSettings.muteAllSounds) {
        playNotificationSound("call");
      }
    }
    if (fromSocketId) partnerSocketId = fromSocketId;
    partnerInCall = true;
    showCallStatus("");
    updateCallUI();
    if (hasLocalCallActive() && localStream && !peerConnection) {
      maybeInitiatePeerOffer();
    }
  });

  socket.on("webrtc-offer", ({ offer, from, fromSocketId } = {}) => {
    if (!activeRoomCode || !offer) return;
    if (from && from !== currentUser?.userId) partnerUserId = from;
    if (fromSocketId) partnerSocketId = fromSocketId;
    const offerHasActiveMedia = /\r?\na=(sendrecv|sendonly)/m.test(offer.sdp || "");
    if (offerHasActiveMedia) {
      partnerInCall = true;
    }

    const pc = ensurePeerConnection();
    enqueueRtcSignal(pc, async () => {
      const polite = isPolitePeer(from, fromSocketId);
      const offerCollision = makingOffer || pc.signalingState !== "stable";

      ignoreOffer = !polite && offerCollision;
      if (ignoreOffer) return;

      try {
        ignoreOffer = false;
        if (offerCollision && pc.signalingState === "have-local-offer") {
          await pc.setLocalDescription({ type: "rollback" });
        }
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        await flushPendingIceCandidates(pc);

        if (hasLocalCallActive() && localStream) {
          addLocalTracksToPeerConnection(pc);
        }

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit("webrtc-answer", {
          roomCode: activeRoomCode,
          answer: pc.localDescription,
          from: currentUser?.userId || "",
          fromSocketId: socket.id,
        });
        updateCallUI();
        runPendingNegotiation(pc);
      } catch (err) {
        console.error("Error handling webrtc-offer:", err);
      }
    });
  });

  socket.on("webrtc-answer", ({ answer, from, fromSocketId } = {}) => {
    if (!activeRoomCode || !answer || !peerConnection) return;
    if (from && from !== currentUser?.userId) partnerUserId = from;
    if (fromSocketId) partnerSocketId = fromSocketId;
    const pc = peerConnection;
    enqueueRtcSignal(pc, async () => {
      if (pc.signalingState !== "have-local-offer") return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(answer));
        ignoreOffer = false;
        await flushPendingIceCandidates(pc);
        updateCallUI();
        runPendingNegotiation(pc);
      } catch (err) {
        console.error("Error handling webrtc-answer:", err);
      }
    });
  });

  socket.on("webrtc-ice-candidate", ({ candidate, from, fromSocketId } = {}) => {
    if (!activeRoomCode || !candidate) return;
    if (from && from !== currentUser?.userId) partnerUserId = from;
    if (fromSocketId) partnerSocketId = fromSocketId;
    const pc = ensurePeerConnection();
    enqueueRtcSignal(pc, async () => {
      try {
        if (pc.remoteDescription && pc.remoteDescription.type) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } else {
          pendingIceCandidates.push(candidate);
        }
      } catch (err) {
        if (!ignoreOffer) console.error("Error adding ICE candidate:", err);
      }
    });
  });

  socket.on("webrtc-call-end", ({ reason } = {}) => {
    if (!activeRoomCode) return;
    if (reason === "left") {
      clearRemoteCallState();
      closePeerConnectionOnly();
      partnerSocketId = null;
      updateCallUI();
      return;
    }
    if (!partnerInCall && !remoteStream && !peerConnection) return;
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

  socket.on("room-closed", ({ roomCode } = {}) => {
    if (!activeRoomCode || (roomCode && roomCode !== activeRoomCode)) return;
    partnerSpotifyTrack = null;
    renderSpotifyPresenceIndicators();
    resetRoomView(false);
  });
});