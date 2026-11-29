window.addEventListener("DOMContentLoaded", () => {
  const socket = io();

  let currentUser = null;
  let activeRoomCode = null;
  let typingTimeout = null;
  let selectedAvatar = "https://api.dicebear.com/9.x/thumbs/svg?seed=Moon";
  let selectedRoomType = "temporary";
  let enteredCode = "";
  let replyingTo = null;

  // Player state
  let activePlatform = null;
  let activePlayer = null;
  let ytPlayerReady = false;
  let playerPollTimer = null;
  let isRemoteSync = false;
  let remoteSyncTimer = null;
  let mediaLoadSeq = 0;
  let pendingSyncState = null;
  let isDraggingTimeline = false;
  let lastKnownDuration = 0;
  const renderedMessageIds = new Set();

  function suppressRemoteSync(ms = 1200) {
    isRemoteSync = true;
    clearTimeout(remoteSyncTimer);
    remoteSyncTimer = setTimeout(() => {
      isRemoteSync = false;
    }, ms);
  }

  // --- DOM ELEMENTS: AUTH ---
  const loginSection = document.getElementById("login-section");
  const authTabs = document.querySelectorAll(".auth-tab");
  const authForms = {
    login: document.getElementById("login-form"),
    register: document.getElementById("register-form"),
  };
  const authErrorMsg = document.getElementById("auth-error-msg");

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
  const confirmCreateBtn = document.getElementById("confirm-create-btn");

  const joinModal = document.getElementById("join-modal");
  const closeJoinBtn = document.getElementById("close-join-btn");
  const codeDisplay = document.getElementById("room-code-display");
  const joinErrorMsg = document.getElementById("join-error-msg");
  const numBtns = document.querySelectorAll(".num-btn");
  const clearBtn = document.getElementById("clear-code-btn");
  const backspaceBtn = document.getElementById("backspace-btn");
  const joinSubmitBtn = document.getElementById("join-submit-btn");

  // --- DOM ELEMENTS: ROOM & CHAT ---
  const displayRoomCode = document.getElementById("display-room-code");
  const activeRoomBadge = document.getElementById("active-room-badge");
  const p1Avatar = document.getElementById("p1-avatar");
  const p1Name = document.getElementById("p1-name");
  const p2Avatar = document.getElementById("p2-avatar");
  const p2Name = document.getElementById("p2-name");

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
      if (modeToggleBtn) modeToggleBtn.textContent = "MODE";
    }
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
  };

  function showAuthError(msg) {
    if (!authErrorMsg) return;
    if (!msg) {
      authErrorMsg.classList.remove("show");
      authErrorMsg.textContent = "";
      return;
    }
    authErrorMsg.textContent = msg;
    authErrorMsg.classList.add("show");
  }

  function completeAuth(userObj) {
    currentUser = userObj;
    localStorage.setItem("jamming_user", JSON.stringify(userObj));
    updateProfileUI();
    showAuthError("");
    loginSection?.classList.remove("active");
  }

  const savedUser = localStorage.getItem("jamming_user");
  if (savedUser) {
    try {
      currentUser = JSON.parse(savedUser);
      updateProfileUI();
      loginSection?.classList.remove("active");
    } catch (_) {
      localStorage.removeItem("jamming_user");
      loginSection?.classList.add("active");
    }
  } else {
    loginSection?.classList.add("active");
  }

  function resetRoomView() {
    if (activeRoomCode && currentUser) {
      socket.emit("leave-room", { roomCode: activeRoomCode, user: currentUser });
    }
    if (isCinemaActive()) exitCinemaMode();
    setSyncBarHidden(false);
    activeRoomCode = null;
    mediaLoadSeq++;
    pendingSyncState = null;
    clearTimeout(typingTimeout);
    destroyActivePlayer();
    renderedMessageIds.clear();
    if (messagesContainer) messagesContainer.innerHTML = "";
    if (typingIndicator) typingIndicator.textContent = "";
    if (searchInput) searchInput.value = "";
    if (displayRoomCode) displayRoomCode.textContent = "------";
    gifPopover?.classList.remove("show");
    clearReplyTarget();
    if (section2) section2.style.display = "none";
    if (section1) section1.style.display = "block";
  }

  document.querySelectorAll(".logout-trigger").forEach((btn) => {
    btn.addEventListener("click", () => {
      resetRoomView();
      localStorage.removeItem("jamming_user");
      currentUser = null;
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
      tab.classList.add("active");
      authForms[tab.dataset.tab]?.classList.add("active");
      showAuthError("");
    });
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

    if (me) {
      if (p1Name) p1Name.textContent = me.fullName || "You";
      if (p1Avatar) p1Avatar.src = me.profilePic || "img/dev.jpg";
    }

    if (partner) {
      if (p2Name) p2Name.textContent = partner.fullName || "Partner";
      if (p2Avatar) {
        p2Avatar.src = partner.profilePic || "img/yuss.jpg";
        p2Avatar.style.opacity = "1";
      }
    } else {
      if (p2Name) p2Name.textContent = "Waiting...";
      if (p2Avatar) {
        p2Avatar.src = "img/yuss.jpg";
        p2Avatar.style.opacity = "0.35";
      }
    }
  }

  async function enterRoom(room) {
    activeRoomCode = room.roomCode;
    if (displayRoomCode) displayRoomCode.textContent = activeRoomCode;

    createModal?.classList.remove("active");
    joinModal?.classList.remove("active");
    if (section1) section1.style.display = "none";
    if (section2) section2.style.display = "block";
    if (messagesContainer) messagesContainer.innerHTML = "";
    if (typingIndicator) typingIndicator.textContent = "";
    if (searchInput) searchInput.value = "";
    renderedMessageIds.clear();
    pendingSyncState = null;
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
    socket.emit("join-room", { roomCode: activeRoomCode, user: currentUser });

    if (room.mediaUrl) {
      if (searchInput) searchInput.value = room.mediaUrl;
      let playbackState = room.playback ? { ...room.playback } : null;
      if (playbackState?.isPlaying && playbackState.updatedAt) {
        const elapsed = Math.max(0, (Date.now() - playbackState.updatedAt) / 1000);
        playbackState.currentTime = (playbackState.currentTime || 0) + elapsed;
      }
      loadMediaEmbed(room.mediaUrl, false, playbackState);
    }
  }

  socket.on("connect", () => {
    if (activeRoomCode && currentUser) {
      socket.emit("join-room", { roomCode: activeRoomCode, user: currentUser });
    }
  });

  socket.on("room-closed", ({ roomCode }) => {
    if (activeRoomCode && roomCode === activeRoomCode) {
      resetRoomView();
    }
  });

  activeRoomBadge?.addEventListener("click", () => {
    if (!activeRoomCode) return;
    navigator.clipboard?.writeText(activeRoomCode);
    const original = displayRoomCode?.textContent;
    if (displayRoomCode) displayRoomCode.textContent = "COPIED!";
    setTimeout(() => {
      if (displayRoomCode) displayRoomCode.textContent = original || activeRoomCode;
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

  createRoomBtn?.addEventListener("click", () => {
    if (!currentUser) return loginSection?.classList.add("active");
    if (createErrorMsg) createErrorMsg.textContent = "";
    fetchExistingRooms();
    createModal?.classList.add("active");
  });

  closeCreateBtn?.addEventListener("click", () => {
    createModal?.classList.remove("active");
  });

  roomTypeCards.forEach((card) => {
    card.addEventListener("click", () => {
      roomTypeCards.forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      selectedRoomType = card.dataset.type || "temporary";
      if (confirmCreateBtn) {
        confirmCreateBtn.textContent =
          selectedRoomType === "permanent"
            ? "Create Permanent Room"
            : "Create Temporary Room";
      }
    });
  });

  confirmCreateBtn?.addEventListener("click", async () => {
    if (!currentUser) return;
    if (createErrorMsg) createErrorMsg.textContent = "";
    confirmCreateBtn.disabled = true;
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: currentUser.userId,
          fullName: currentUser.fullName,
          profilePic: currentUser.profilePic,
          roomType: selectedRoomType,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (createErrorMsg) createErrorMsg.textContent = data.error || "Unable to create room.";
        return;
      }
      await enterRoom(data);
    } catch (_) {
      if (createErrorMsg) createErrorMsg.textContent = "Server unreachable. Please try again.";
    } finally {
      confirmCreateBtn.disabled = false;
    }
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

  leaveRoomBtn?.addEventListener("click", resetRoomView);

  socket.on("room-updated", (room) => {
    if (!activeRoomCode || room?.roomCode !== activeRoomCode) return;
    updateParticipantsBar(room);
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
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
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

    const bubbleHtml = `
      <div class="msg-bubble ${isMine ? "mine" : "theirs"}">
        ${authorHtml}
        ${replyHtml}
        ${bodyHtml}
        <div class="msg-footer">
          <span class="msg-time">${formatTimestamp(msg.createdAt)}</span>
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

  socket.on("receive-message", (msg) => appendMessage(msg));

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
      /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
    );
    if (ytMatch) {
      return {
        platform: "YOUTUBE",
        id: ytMatch[1],
        embedUrl: `https://www.youtube.com/embed/${ytMatch[1]}?enablejsapi=1&autoplay=1&rel=0`,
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

  function waitForYouTubePlayer(timeoutMs = 4000) {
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
    if (isRemoteSync || !activeRoomCode) return;
    const safeTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : undefined;
    socket.emit("sync-video", { roomCode: activeRoomCode, action, currentTime: safeTime });
  }

  function teardownCurrentPlayer() {
    clearInterval(playerPollTimer);
    ytPlayerReady = false;
    lastKnownDuration = 0;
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

  function destroyActivePlayer() {
    teardownCurrentPlayer();
    if (videoStage) {
      videoStage.innerHTML = `<p class="video-placeholder">Paste any video or stream link above & press Enter</p>`;
    }
    if (platformBadge) platformBadge.textContent = "SYNC";
    if (playPauseBtn) playPauseBtn.textContent = "▶";
    if (timeDisplay) timeDisplay.textContent = "00:00 / 00:00";
    if (timelineSlider) timelineSlider.value = 0;
  }

  async function applyRemoteSync({ action, currentTime }) {
    if (!activePlayer) return;
    suppressRemoteSync(1200);

    try {
      if (activePlatform === "YOUTUBE") {
        if (!ytPlayerReady) {
          pendingSyncState = {
            currentTime: typeof currentTime === "number" ? currentTime : pendingSyncState?.currentTime,
            isPlaying: action === "play" ? true : action === "pause" ? false : pendingSyncState?.isPlaying,
          };
          return;
        }
        if (typeof currentTime === "number" && typeof activePlayer.getCurrentTime === "function") {
          if (Math.abs(activePlayer.getCurrentTime() - currentTime) > 1) {
            activePlayer.seekTo(currentTime, true);
          }
        }
        if (action === "play" && typeof activePlayer.playVideo === "function") activePlayer.playVideo();
        if (action === "pause" && typeof activePlayer.pauseVideo === "function") activePlayer.pauseVideo();
      } else if (activePlatform === "VIMEO") {
        if (typeof currentTime === "number") {
          const cur = await activePlayer.getCurrentTime().catch(() => null);
          if (cur === null || Math.abs(cur - currentTime) > 0.75) {
            await activePlayer.setCurrentTime(currentTime).catch(() => {});
          }
        }
        if (action === "play") await activePlayer.play().catch(() => {});
        if (action === "pause") await activePlayer.pause().catch(() => {});
      } else if (activePlatform === "SOUNDCLOUD") {
        if (typeof currentTime === "number") activePlayer.seekTo(currentTime * 1000);
        if (action === "play") activePlayer.play();
        if (action === "pause") activePlayer.pause();
      } else if (activePlayer instanceof HTMLVideoElement) {
        if (typeof currentTime === "number" && Math.abs(activePlayer.currentTime - currentTime) > 0.75) {
          activePlayer.currentTime = currentTime;
        }
        if (action === "play") activePlayer.play().catch(() => {});
        if (action === "pause") activePlayer.pause();
      }
    } catch (_) {}
  }

  async function loadMediaEmbed(rawUrl, broadcast = true, playbackState = null) {
    let parsed = parseMediaUrl(rawUrl);
    if (!parsed || !videoStage) return;

    const seq = ++mediaLoadSeq;
    pendingSyncState = playbackState ? { ...playbackState } : null;
    teardownCurrentPlayer();

    // Resolve arbitrary links via backend API
    if (parsed.platform === "RESOLVE") {
      if (platformBadge) platformBadge.textContent = "LOADING...";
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
    if (platformBadge) platformBadge.textContent = parsed.platform;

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
        playerVars: { autoplay: shouldAutoPlay ? 1 : 0, rel: 0 },
        events: {
          onReady: (e) => {
            if (seq !== mediaLoadSeq) return;
            ytPlayerReady = true;
            const stateToApply = pendingSyncState || initialState;
            pendingSyncState = null;

            if (stateToApply) {
              suppressRemoteSync(1200);
              if (typeof stateToApply.currentTime === "number" && stateToApply.currentTime > 0) {
                e.target.seekTo(stateToApply.currentTime, true);
              }
              if (stateToApply.isPlaying === false) {
                e.target.pauseVideo();
                if (playPauseBtn) playPauseBtn.textContent = "▶";
              } else if (stateToApply.isPlaying === true) {
                e.target.playVideo();
                if (playPauseBtn) playPauseBtn.textContent = "❚❚";
              }
            }

            playerPollTimer = setInterval(() => {
              if (!activePlayer || typeof activePlayer.getCurrentTime !== "function") return;
              updateTimelineUI(activePlayer.getCurrentTime(), activePlayer.getDuration());
            }, 500);
          },
          onStateChange: (e) => {
            const t = typeof e.target.getCurrentTime === "function" ? e.target.getCurrentTime() : 0;
            if (e.data === YT.PlayerState.PLAYING) {
              if (playPauseBtn) playPauseBtn.textContent = "❚❚";
              emitSync("play", t);
            } else if (e.data === YT.PlayerState.PAUSED) {
              if (playPauseBtn) playPauseBtn.textContent = "▶";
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
      const stateToApply = pendingSyncState || initialState;
      pendingSyncState = null;
      if (stateToApply) {
        suppressRemoteSync(1200);
        if (typeof stateToApply.currentTime === "number" && stateToApply.currentTime > 0) {
          vimeo.setCurrentTime(stateToApply.currentTime).catch(() => {});
        }
        if (stateToApply.isPlaying === false) {
          vimeo.pause().catch(() => {});
          if (playPauseBtn) playPauseBtn.textContent = "▶";
        }
      }
      vimeo.on("play", async () => {
        if (playPauseBtn) playPauseBtn.textContent = "❚❚";
        emitSync("play", await vimeo.getCurrentTime());
      });
      vimeo.on("pause", async () => {
        if (playPauseBtn) playPauseBtn.textContent = "▶";
        emitSync("pause", await vimeo.getCurrentTime());
      });
      vimeo.on("seeked", (d) => emitSync("seek", d.seconds));
      vimeo.on("timeupdate", (d) => updateTimelineUI(d.seconds, d.duration));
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
        const stateToApply = pendingSyncState || initialState;
        pendingSyncState = null;
        sc.getDuration((dur) => {
          if (dur > 0) lastKnownDuration = dur / 1000;
        });
        if (stateToApply) {
          suppressRemoteSync(1200);
          if (typeof stateToApply.currentTime === "number" && stateToApply.currentTime > 0) {
            sc.seekTo(stateToApply.currentTime * 1000);
          }
          if (stateToApply.isPlaying === false) {
            sc.pause();
            if (playPauseBtn) playPauseBtn.textContent = "▶";
          }
        }
      });
      sc.bind(SC.Widget.Events.PLAY, () => {
        if (playPauseBtn) playPauseBtn.textContent = "❚❚";
        sc.getPosition((ms) => emitSync("play", ms / 1000));
      });
      sc.bind(SC.Widget.Events.PAUSE, () => {
        if (playPauseBtn) playPauseBtn.textContent = "▶";
        sc.getPosition((ms) => emitSync("pause", ms / 1000));
      });
      sc.bind(SC.Widget.Events.PLAY_PROGRESS, (d) => {
        if (lastKnownDuration > 0) {
          updateTimelineUI(d.currentPosition / 1000, lastKnownDuration);
        } else {
          sc.getDuration((dur) => updateTimelineUI(d.currentPosition / 1000, dur / 1000));
        }
      });
    } else if (parsed.platform === "HLS" || parsed.platform === "DIRECT") {
      const video = document.createElement("video");
      video.className = "active-player";
      video.controls = true;
      video.autoplay = shouldAutoPlay;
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
          const stateToApply = pendingSyncState || initialState;
          pendingSyncState = null;
          if (!stateToApply) return;
          suppressRemoteSync(1200);
          if (typeof stateToApply.currentTime === "number" && stateToApply.currentTime > 0) {
            video.currentTime = stateToApply.currentTime;
          }
          if (stateToApply.isPlaying === false) {
            video.pause();
            if (playPauseBtn) playPauseBtn.textContent = "▶";
          } else if (stateToApply.isPlaying === true) {
            video.play().catch(() => {});
          }
        },
        { once: true }
      );
      video.addEventListener("play", () => {
        if (playPauseBtn) playPauseBtn.textContent = "❚❚";
        emitSync("play", video.currentTime);
      });
      video.addEventListener("pause", () => {
        if (playPauseBtn) playPauseBtn.textContent = "▶";
        emitSync("pause", video.currentTime);
      });
      video.addEventListener("seeked", () => emitSync("seek", video.currentTime));
      video.addEventListener("timeupdate", () => updateTimelineUI(video.currentTime, video.duration));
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

    if (broadcast && activeRoomCode) {
      socket.emit("sync-video", {
        roomCode: activeRoomCode,
        action: "load",
        url: rawUrl.trim(),
      });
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
    const pct = Number(timelineSlider.value) / 100;
    if (activePlatform === "YOUTUBE" && ytPlayerReady && typeof activePlayer.getDuration === "function") {
      const target = pct * activePlayer.getDuration();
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
        activePlayer.seekTo(targetMs);
        emitSync("seek", targetMs / 1000);
      });
    } else if (activePlayer instanceof HTMLVideoElement && activePlayer.duration) {
      activePlayer.currentTime = pct * activePlayer.duration;
    }
  });

  // --- INCOMING PARTNER VIDEO SYNC ---
  socket.on("video-synced", async ({ action, url, currentTime }) => {
    if (action === "load" && url) {
      if (searchInput) searchInput.value = url;
      loadMediaEmbed(url, false);
      return;
    }

    if (!activePlayer) {
      if (action === "play" || action === "pause" || action === "seek") {
        pendingSyncState = {
          currentTime: typeof currentTime === "number" ? currentTime : pendingSyncState?.currentTime,
          isPlaying: action === "play" ? true : action === "pause" ? false : pendingSyncState?.isPlaying,
        };
      }
      return;
    }

    await applyRemoteSync({ action, currentTime });
  });
});