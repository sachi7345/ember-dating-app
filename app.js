(() => {
  'use strict';

  const TOKEN_KEY = 'ember_auth_token_v2';
  const ALL_INTERESTS = [
    'Coffee', 'Cocktails', 'Music', 'Travel', 'Cooking', 'Fitness',
    'Rooftops', 'Movies', 'Photography', 'Dancing', 'Hiking', 'Art',
    'Wine', 'Foodie', 'Books', 'Gaming', 'Comedy', 'Beaches'
  ];

  let authToken = localStorage.getItem(TOKEN_KEY) || '';
  let currentUser = null;
  let discoverProfiles = [];
  let likesProfiles = [];
  let likesUnlocked = false;
  let matchesList = [];
  let planCatalog = { currency: 'INR', symbol: '₹', plans: [], freeChatLimit: 3 };
  let gateways = { stripeConfigured: false, razorpayConfigured: false, razorpayKeyId: null, demoAvailable: true };

  let activeView = 'discover';
  let activeChatId = null;
  let activeChatPeer = null;
  let activeChatMessages = [];
  let activeChatUnlocked = true;

  let sseSource = null;
  let fallbackPollTimer = null;
  let typingHideTimer = null;
  let lastTypingSentTs = 0;

  let safetyTargetId = null;
  let pendingMatchId = null;
  let selectedPlan = 'quarterly';
  let selectedCurrency = 'INR';
  let selectedGateway = 'upi';
  let selectedUpiApp = 'phonepe';
  let currentUpiIntent = null;
  let signupGender = 'man';
  let editedInterests = [];
  let photoIndexMap = {};
  let toastTimer = null;

  let mediaRecorder = null;
  let audioChunks = [];
  let recordStream = null;
  let recordStartTs = 0;
  let recordTimer = null;

  // KYC / Face verification state
  let kycMethod = 'face';
  let kycStream = null;
  let kycSelfieDataUrl = '';
  let kycDocDataUrl = '';
  let pendingRefCode = '';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function formatDate(ts) {
    return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function getInitial(name) {
    return (name || 'Y').trim().charAt(0).toUpperCase() || 'Y';
  }

  function announce(msg) {
    const el = $('#sr-announcer');
    if (!el) return;
    el.textContent = '';
    requestAnimationFrame(() => { el.textContent = msg; });
  }

  function showToast(msg) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  async function api(path, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const res = await fetch(path, { ...options, headers, credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function setToken(token) {
    authToken = token || '';
    if (authToken) localStorage.setItem(TOKEN_KEY, authToken);
    else localStorage.removeItem(TOKEN_KEY);
  }

  function isPremiumActive() {
    return Boolean(currentUser && currentUser.premium && currentUser.premium.active);
  }

  function getGenderRuleText(gender) {
    return gender === 'man'
      ? 'Showing Women only (Male account)'
      : 'Showing Men only (Female account)';
  }

  function isFilterActive() {
    if (!currentUser?.filters) return false;
    const f = currentUser.filters;
    return f.minAge !== 18 || f.maxAge !== 45 || f.maxDistance !== 50 || f.intent !== 'any' || f.onlineOnly || f.verifiedOnly;
  }

  function findKnownProfile(id) {
    return (
      discoverProfiles.find((p) => p.id === id) ||
      likesProfiles.find((p) => p.id === id && !p.locked) ||
      matchesList.find((m) => m.id === id)?.profile ||
      (activeChatPeer && activeChatPeer.id === id ? activeChatPeer : null)
    );
  }

  // Real-time SSE connection with automatic polling fallback (for serverless Vercel)
  function stopFallbackPolling() {
    if (fallbackPollTimer) { clearInterval(fallbackPollTimer); fallbackPollTimer = null; }
  }

  function startFallbackPolling() {
    if (fallbackPollTimer || !authToken) return;
    fallbackPollTimer = setInterval(async () => {
      if (!currentUser) return;
      try {
        if (activeChatId && !$('#chat-panel').hidden && activeView === 'matches') {
          await loadChatThread(activeChatId, true);
        } else if (activeView === 'matches') {
          const m = await api('/api/matches');
          matchesList = m.matches || [];
          renderMatches();
        }
      } catch { /* ignore transient poll errors */ }
    }, 3000);
  }

  function disconnectSse() {
    if (sseSource) {
      sseSource.close();
      sseSource = null;
    }
    stopFallbackPolling();
  }

  function connectSse() {
    disconnectSse();
    if (!authToken) return;
    fetch(`/api/events?token=${encodeURIComponent(authToken)}`, { method: 'GET' })
      .then((res) => {
        if (res.status === 204 || res.headers.get('X-Ember-Realtime') === 'poll') {
          startFallbackPolling();
          return;
        }
        startEventSource();
      })
      .catch(() => startFallbackPolling());
  }

  function startEventSource() {
    if (!authToken || sseSource) return;
    sseSource = new EventSource(`/api/events?token=${encodeURIComponent(authToken)}`);
    sseSource.onerror = () => {
      if (sseSource) { sseSource.close(); sseSource = null; }
      startFallbackPolling();
    };

    sseSource.addEventListener('message', async (e) => {
      const data = JSON.parse(e.data);
      if (activeChatId === data.peerId && !$('#chat-panel').hidden) {
        await loadChatThread(data.peerId, false);
        $('#chat-typing').hidden = true;
      } else {
        showToast(`New message from ${data.fromName || 'a match'}`);
      }
      const mData = await api('/api/matches');
      matchesList = mData.matches || [];
      renderMatches();
      updateCounters();
    });

    sseSource.addEventListener('read', (e) => {
      const data = JSON.parse(e.data);
      if (activeChatId === data.peerId) {
        for (const msg of activeChatMessages) {
          if (msg.from === 'me' && data.readIds.includes(msg.id)) msg.readAt = data.readAt;
        }
        renderChatMessages(false);
      }
    });

    sseSource.addEventListener('typing', (e) => {
      const data = JSON.parse(e.data);
      if (activeChatId === data.fromId && !$('#chat-panel').hidden) {
        const el = $('#chat-typing');
        el.hidden = false;
        clearTimeout(typingHideTimer);
        typingHideTimer = setTimeout(() => { el.hidden = true; }, 1600);
      }
    });

    sseSource.addEventListener('match', async (e) => {
      const data = JSON.parse(e.data);
      await refreshAllData();
      if (data.profile) openMatchModal(data.profile);
    });

    sseSource.addEventListener('like', async () => {
      await refreshAllData();
      showToast('Someone new liked you!');
    });

    sseSource.addEventListener('subscription', async (e) => {
      currentUser = JSON.parse(e.data);
      await refreshAllData();
    });

    sseSource.addEventListener('verification', async (e) => {
      currentUser = JSON.parse(e.data);
      syncProfileUi();
      await refreshAllData();
      if (currentUser.verified) showToast('Identity verified! Blue badge unlocked.');
      else if (currentUser.verification?.status === 'rejected') showToast('Verification needs another try.');
    });
  }

  // Auth shell
  function showAuthScreen(errorMsg = '') {
    disconnectSse();
    $('#auth-screen').hidden = false;
    $('#app-shell').hidden = true;
    const errEl = $('#auth-error');
    if (errorMsg) {
      errEl.textContent = errorMsg;
      errEl.hidden = false;
    } else {
      errEl.hidden = true;
    }
  }

  function showAppShell() {
    $('#auth-screen').hidden = true;
    $('#app-shell').hidden = false;
    connectSse();
  }

  async function refreshAllData() {
    const [disc, likes, matches] = await Promise.all([
      api('/api/discover'),
      api('/api/likes'),
      api('/api/matches')
    ]);
    discoverProfiles = disc.profiles || [];
    likesProfiles = likes.profiles || [];
    likesUnlocked = Boolean(likes.unlocked);
    matchesList = matches.matches || [];
    if (matches.user) currentUser = matches.user;

    updateCounters(disc.counts);
    syncProfileUi();
    syncPremiumUi();
    renderCardStack();
    renderLikes();
    renderMatches();
  }

  function updateCounters(countsOverride) {
    const remaining = countsOverride ? countsOverride.remaining : discoverProfiles.length;
    const likes = countsOverride ? countsOverride.likes : likesProfiles.length;
    const matchesCount = countsOverride ? countsOverride.matches : matchesList.length;
    const unread = countsOverride ? countsOverride.unread : matchesList.filter((m) => m.unread).length;

    $('#stat-remaining').textContent = String(remaining);
    $('#stat-likes').textContent = String(likes);
    $('#stat-matches').textContent = String(matchesCount);

    const likesBadge = $('#likes-badge');
    likesBadge.textContent = String(likes);
    likesBadge.hidden = likes === 0;

    const matchesBadge = $('#matches-badge');
    matchesBadge.textContent = String(unread);
    matchesBadge.hidden = unread === 0;

    $('#filter-badge').hidden = !isFilterActive();
    $('#action-undo').disabled = !currentUser?.canUndo;
    $('#action-pass').disabled = discoverProfiles.length === 0;
    $('#action-super').disabled = discoverProfiles.length === 0;
    $('#action-like').disabled = discoverProfiles.length === 0;
    $('#action-info').disabled = discoverProfiles.length === 0;
  }

  // Plans & Boost
  async function loadPlans(currency = selectedCurrency) {
    selectedCurrency = currency === 'USD' ? 'USD' : 'INR';
    const data = await api(`/api/plans?currency=${encodeURIComponent(selectedCurrency)}`);
    planCatalog = data;
    gateways = data.gateways || gateways;
    renderPlanOptions();
  }

  function renderPlanOptions() {
    $$('.curr-btn').forEach((btn) => {
      const active = btn.dataset.currency === selectedCurrency;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    const grid = $('#plan-grid');
    grid.innerHTML = (planCatalog.plans || []).map((plan) => {
      const active = plan.key === selectedPlan;
      const badgeHtml = plan.badge
        ? `<span class="plan-tag ${plan.badgeType || 'popular'}">${escapeHtml(plan.badge)}</span>`
        : '';
      return `
        <button type="button" class="plan-option ${active ? 'selected' : ''}" data-plan="${escapeHtml(plan.key)}" role="radio" aria-checked="${active}">
          ${badgeHtml}
          <div class="plan-option-head">
            <strong>${escapeHtml(plan.label)}</strong>
            <span class="plan-price">${escapeHtml(plan.displayPerMonth)}<small>/mo</small></span>
          </div>
          <span class="plan-meta">${escapeHtml(plan.meta)}</span>
        </button>
      `;
    }).join('');

    grid.querySelectorAll('.plan-option').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedPlan = btn.dataset.plan;
        renderPlanOptions();
      });
    });

    const upiOnly = Boolean(gateways.upiOnly);
    if (upiOnly) selectedGateway = 'upi';

    const currToggle = $('.currency-toggle');
    if (currToggle) currToggle.hidden = upiOnly;
    const gwRow = $('.gateway-row');
    if (gwRow) gwRow.hidden = upiOnly;

    $$('.gateway-btn').forEach((btn) => {
      const disabled = upiOnly && btn.dataset.gateway !== 'upi';
      btn.hidden = disabled;
      const active = btn.dataset.gateway === selectedGateway;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    const upiBox = $('#upi-box');
    const upiLiveStage = $('#upi-live-stage');
    const subBtn = $('#premium-subscribe-btn');
    if (upiBox) upiBox.hidden = selectedGateway !== 'upi';
    if (upiLiveStage) upiLiveStage.hidden = true;
    subBtn.hidden = false;

    $$('.upi-app-btn').forEach((btn) => {
      const active = btn.dataset.upiApp === selectedUpiApp;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    const appNames = { phonepe: 'PhonePe', paytm: 'Paytm', gpay: 'GPay', bhim: 'BHIM / UPI' };
    const noteEl = $('#gateway-note');
    if (selectedGateway === 'upi') {
      noteEl.innerHTML = gateways.upiConfigured
        ? `Pay directly to <strong>${escapeHtml(gateways.upiMerchantVpa)}</strong> via ${appNames[selectedUpiApp]} (also supports RuPay Credit Card on UPI). Submit your UTR to verify.`
        : `Supports <strong>PhonePe, Paytm, GPay &amp; BHIM</strong>. <code>UPI_MERCHANT_VPA</code> is not set — runs in Demo Mode with zero real charge.`;
    } else if (selectedGateway === 'stripe') {
      noteEl.innerHTML = gateways.stripeConfigured
        ? 'Live <strong>Stripe Checkout</strong> configured. You will be redirected to pay.'
        : '<code>STRIPE_SECRET_KEY</code> not set — runs safely in Demo Mode (zero real charge).';
    } else if (selectedGateway === 'razorpay') {
      noteEl.innerHTML = gateways.razorpayConfigured
        ? 'Live <strong>Razorpay</strong> configured (supports UPI, PhonePe, Paytm, GPay &amp; cards).'
        : '<code>RAZORPAY_KEY_ID</code> / <code>RAZORPAY_KEY_SECRET</code> not set — runs in Demo Mode.';
    }

    const plan = (planCatalog.plans || []).find((p) => p.key === selectedPlan) || planCatalog.plans?.[1];
    if (plan) {
      if (selectedGateway === 'upi') {
        const suffix = gateways.upiConfigured ? '' : ' (Demo)';
        subBtn.textContent = `Pay ${plan.totalDisplay} via ${appNames[selectedUpiApp]}${suffix}`;
      } else {
        const demoTag = (
          (selectedGateway === 'stripe' && !gateways.stripeConfigured) ||
          (selectedGateway === 'razorpay' && !gateways.razorpayConfigured)
        ) ? ' (Demo)' : '';
        subBtn.textContent = `Start ${plan.label} Plan — ${plan.totalDisplay}${demoTag}`;
      }
    }
  }

  function syncPremiumUi() {
    if (!currentUser) return;
    const plus = isPremiumActive();
    const limit = currentUser.freeChatLimit || 3;
    const used = Math.min(currentUser.freeChatsUsed || 0, limit);
    const planLabel = plus ? (currentUser.premium.plan || 'plus').replace(/^./, (c) => c.toUpperCase()) : '';

    // Boost pill
    const boostBtn = $('#header-boost-btn');
    const boostLabel = $('#header-boost-label');
    const boostActive = Boolean(currentUser.boostUntil && currentUser.boostUntil > Date.now());
    boostBtn.classList.toggle('is-active', boostActive);
    if (boostActive) {
      const mins = Math.max(1, Math.ceil((currentUser.boostUntil - Date.now()) / 60000));
      boostLabel.textContent = `${mins}m`;
    } else {
      boostLabel.textContent = 'Boost';
    }

    const headerBtn = $('#header-plan-btn');
    headerBtn.classList.toggle('is-plus', plus);
    $('#header-plan-label').textContent = plus ? 'Plus Active' : 'Plus';

    const quotaBtn = $('#matches-quota-btn');
    const lockedMatches = matchesList.filter((m) => m.matchLocked).length;
    const betaFree = Boolean(currentUser.betaFree);
    quotaBtn.classList.toggle('is-plus', plus || betaFree);
    quotaBtn.classList.toggle('at-limit', !plus && !betaFree && (used >= limit || lockedMatches > 0));
    quotaBtn.textContent = betaFree && !plus
      ? 'Free Beta · Unlimited'
      : plus
        ? `${planLabel} · Unlimited`
        : lockedMatches > 0
          ? `${lockedMatches} locked · ${used}/${limit} chats`
          : `${used} / ${limit} free chats`;

    const planTitle = $('#profile-plan-title');
    const planDesc = $('#profile-plan-desc');
    const planBadge = $('#profile-plan-badge');
    const quotaMeter = $('#profile-quota-meter');
    const upgradeBtn = $('#profile-upgrade-btn');
    const cancelBtn = $('#profile-cancel-plan-btn');

    if (plus) {
      planTitle.textContent = `Ember Plus (${planLabel})`;
      planDesc.textContent = `Unlimited chats, unblurred Likes You & boosts (${currentUser.premium.currency || 'INR'}). Renews ${formatDate(currentUser.premium.expiresAt)}.`;
      planBadge.textContent = 'Active';
      planBadge.classList.add('is-plus');
      quotaMeter.hidden = true;
      upgradeBtn.textContent = 'Change Plan';
      cancelBtn.hidden = false;
    } else {
      planTitle.textContent = 'Free Plan';
      planDesc.textContent = used >= limit
        ? `You've messaged ${limit} people. Upgrade to message new matches & unlock Likes You.`
        : `Message up to ${limit} people free. Upgrade to unlock Likes You & unlimited chats.`;
      planBadge.textContent = 'Free';
      planBadge.classList.remove('is-plus');
      quotaMeter.hidden = false;
      $('#profile-quota-fill').style.width = `${(used / limit) * 100}%`;
      $('#profile-quota-label').textContent = `${used} of ${limit} free chats used`;
      upgradeBtn.textContent = 'Upgrade to Ember Plus';
      cancelBtn.hidden = true;
    }

    if (activeChatId && !$('#chat-panel').hidden) {
      $('#chat-paywall-bar').hidden = activeChatUnlocked;
      $('#chat-form').classList.toggle('is-locked', !activeChatUnlocked);
      $('#chat-input').placeholder = activeChatUnlocked ? 'Say something playful...' : 'Upgrade to Ember Plus to message this match';
      $('#chat-input').readOnly = !activeChatUnlocked;
      $('#chat-photo-btn').disabled = !activeChatUnlocked;
      $('#chat-voice-btn').disabled = !activeChatUnlocked;
    }
  }

  async function openPremiumModal(reasonHtml) {
    await loadPlans(gateways.upiOnly ? 'INR' : (currentUser?.currency || 'INR'));
    selectedCurrency = gateways.upiOnly ? 'INR' : (currentUser?.currency || 'INR');
    if (gateways.upiOnly) selectedGateway = 'upi';
    selectedPlan = isPremiumActive() && currentUser.premium.plan ? currentUser.premium.plan : 'quarterly';
    renderPlanOptions();
    const reasonEl = $('#premium-reason');
    if (reasonHtml) reasonEl.innerHTML = reasonHtml;
    else if (isPremiumActive()) reasonEl.innerHTML = `Your <strong>${escapeHtml(currentUser.premium.plan)}</strong> plan is active.`;
    else reasonEl.innerHTML = `Upgrade to unlock <strong>unlimited chats</strong>, <strong>See Who Liked You</strong>, and <strong>unlimited Boosts</strong>.`;
    $('#premium-modal').hidden = false;
  }

  async function startCheckout() {
    try {
      // Direct UPI flow (PhonePe / Paytm / GPay / BHIM)
      if (selectedGateway === 'upi') {
        const intent = await api('/api/billing/upi/create', {
          method: 'POST',
          body: JSON.stringify({ plan: selectedPlan, app: selectedUpiApp })
        });
        currentUpiIntent = intent;

        if (intent.live) {
          // Real merchant VPA configured: show copy ID + deep link + UTR submission
          const linkMap = { phonepe: intent.links.phonepe, paytm: intent.links.paytm, gpay: intent.links.gpay, bhim: intent.links.upi };
          const labelMap = { phonepe: 'PhonePe', paytm: 'Paytm', gpay: 'GPay', bhim: 'UPI App' };
          $('#upi-merchant-vpa-text').textContent = `${intent.vpa} · ₹${intent.amount}`;
          const deepBtn = $('#upi-deeplink-btn');
          deepBtn.href = linkMap[selectedUpiApp] || intent.links.upi;
          deepBtn.textContent = `Open ${labelMap[selectedUpiApp]} to Pay ₹${intent.amount}`;
          $('#upi-live-stage').hidden = false;
          $('#premium-subscribe-btn').hidden = true;
          return;
        }

        // Demo UPI confirmation when UPI_MERCHANT_VPA isn't configured
        const res = await api('/api/billing/upi/submit', {
          method: 'POST',
          body: JSON.stringify({
            plan: selectedPlan,
            app: selectedUpiApp,
            payerVpa: $('#upi-payer-vpa').value.trim(),
            ref: intent.ref
          })
        });
        currentUser = res.user;
        activeChatUnlocked = true;
        closeModal('premium-modal');
        await refreshAllData();
        if (activeChatId && !$('#chat-panel').hidden) await loadChatThread(activeChatId);
        showToast(`Ember Plus (${res.plan.label}) activated via ${selectedUpiApp.toUpperCase()} (Demo)!`);
        return;
      }

      const res = await api('/api/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ plan: selectedPlan, currency: selectedCurrency, gateway: selectedGateway })
      });
      if (res.mode === 'stripe' && res.checkoutUrl) {
        window.location.href = res.checkoutUrl;
        return;
      }
      if (res.mode === 'razorpay' && res.orderId) {
        await loadExternalScript('https://checkout.razorpay.com/v1/checkout.js');
        const rzp = new window.Razorpay({
          key: res.keyId,
          amount: res.amount,
          currency: res.currency,
          name: 'Ember Plus',
          description: `${res.planLabel} Plan`,
          order_id: res.orderId,
          prefill: { name: currentUser.name, email: currentUser.email },
          handler: async (payment) => {
            const verified = await api('/api/billing/razorpay/verify', { method: 'POST', body: JSON.stringify(payment) });
            currentUser = verified.user;
            activeChatUnlocked = true;
            closeModal('premium-modal');
            await refreshAllData();
            if (activeChatId && !$('#chat-panel').hidden) await loadChatThread(activeChatId);
            showToast('Payment verified! Ember Plus activated.');
          }
        });
        rzp.open();
        return;
      }
      currentUser = res.user;
      activeChatUnlocked = true;
      closeModal('premium-modal');
      await refreshAllData();
      if (activeChatId && !$('#chat-panel').hidden) await loadChatThread(activeChatId);
      showToast(`Ember Plus (${res.plan.label}) activated (Demo)!`);
    } catch (err) {
      showToast(err.message);
    }
  }

  function loadExternalScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load payment SDK.'));
      document.head.appendChild(s);
    });
  }

  // Discover Cards with multi-photo dots + Boosted / Live badges
  function renderCardStack() {
    const stack = $('#card-stack');
    const empty = $('#empty-stack');
    stack.innerHTML = '';

    if (discoverProfiles.length === 0) {
      empty.hidden = false;
      $('#empty-stack-reason').textContent = isFilterActive()
        ? 'Try widening your age, distance, or intent filters.'
        : 'You have swiped through everyone in your pool. Reset the stack to explore again.';
      updateCounters();
      return;
    }

    empty.hidden = true;
    const visible = discoverProfiles.slice(0, 3).reverse();
    visible.forEach((profile, i) => {
      const depth = visible.length - 1 - i;
      const card = document.createElement('article');
      card.className = 'swipe-card' + (depth === 1 ? ' is-behind' : depth >= 2 ? ' is-far' : '');
      card.dataset.id = profile.id;

      const photos = profile.photos && profile.photos.length ? profile.photos : [profile.gender === 'man' ? 'assets/rohan.jpg' : 'assets/aanya.jpg'];
      const pIdx = (photoIndexMap[profile.id] || 0) % photos.length;
      const dotsHtml = photos.length > 1
        ? `<div class="photo-dots">${photos.map((_, idx) => `<span class="photo-dot ${idx === pIdx ? 'active' : ''}"></span>`).join('')}</div>`
        : '';

      const badges = [
        profile.boosted ? '<span class="status-pill badge-boosted">&#9889; Boosted</span>' : '',
        profile.isRealUser ? '<span class="status-pill badge-live">Real Member</span>' : '',
        profile.online ? '<span class="status-pill"><span class="status-dot"></span>Active now</span>' : '',
        `<span class="status-pill intent-pill">${escapeHtml(profile.intent)}</span>`
      ].filter(Boolean).join('');

      card.innerHTML = `
        <div class="card-fallback-bg" style="background:${profile.accent};" aria-hidden="true">${escapeHtml(getInitial(profile.name))}</div>
        <img class="card-media" src="${escapeHtml(photos[pIdx])}" alt="${escapeHtml(profile.name)}, ${profile.age}" draggable="false" onerror="this.style.opacity='0'" />
        ${dotsHtml}
        <div class="card-scrim"></div>
        <div class="stamp stamp-like" aria-hidden="true">LIKE</div>
        <div class="stamp stamp-pass" aria-hidden="true">PASS</div>
        <div class="stamp stamp-super" aria-hidden="true">SPARK</div>
        <div class="photo-tap-zones" aria-hidden="true"><div data-tap="prev"></div><div data-tap="next"></div></div>
        <div class="card-info">
          <div class="card-top-meta">${badges}</div>
          <div class="card-title-row">
            <h2 class="card-name">${escapeHtml(profile.name)} <span class="card-age">${profile.age}</span>${profile.verified ? '<span class="verified-badge" title="Verified identity" aria-label="Verified"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg></span>' : ''}</h2>
            <button type="button" class="card-expand-btn" data-detail-id="${profile.id}" aria-label="View profile details">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><polyline points="6 15 12 9 18 15"></polyline></svg>
            </button>
          </div>
          <p class="card-sub">${escapeHtml(profile.job)} &middot; ${profile.distanceKm} km away</p>
          <p class="card-bio">${escapeHtml(profile.bio)}</p>
          <div class="chip-row">${(profile.interests || []).slice(0, 3).map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join('')}</div>
        </div>
      `;

      if (depth === 0) attachDragHandlers(card, profile, photos.length);
      card.querySelector('.card-expand-btn').addEventListener('click', (e) => { e.stopPropagation(); openDetailModal(profile.id); });
      stack.appendChild(card);
    });
  }

  function attachDragHandlers(card, profile, photoCount) {
    let startX = 0, startY = 0, dx = 0, dy = 0, dragging = false, moved = false;
    const likeStamp = card.querySelector('.stamp-like');
    const passStamp = card.querySelector('.stamp-pass');
    const superStamp = card.querySelector('.stamp-super');

    card.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true; moved = false; startX = e.clientX; startY = e.clientY; dx = 0; dy = 0;
      card.classList.add('is-dragging');
      card.setPointerCapture(e.pointerId);
    });

    card.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      dx = e.clientX - startX; dy = e.clientY - startY;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
      card.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${dx * 0.045}deg)`;
      likeStamp.style.opacity = String(Math.max(0, Math.min(1, dx / 95)));
      passStamp.style.opacity = String(Math.max(0, Math.min(1, -dx / 95)));
      superStamp.style.opacity = String(dy < -40 && Math.abs(dx) < 80 ? Math.max(0, Math.min(1, -dy / 110)) : 0);
    });

    card.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false; card.classList.remove('is-dragging');
      if (!moved) {
        const tap = e.target.closest('[data-tap]');
        if (tap && photoCount > 1) {
          const dir = tap.dataset.tap === 'next' ? 1 : -1;
          photoIndexMap[profile.id] = ((photoIndexMap[profile.id] || 0) + dir + photoCount) % photoCount;
          renderCardStack();
        }
        return;
      }
      if (dx > 105) commitSwipe(profile.id, 'like', card);
      else if (dx < -105) commitSwipe(profile.id, 'pass', card);
      else if (dy < -110 && Math.abs(dx) < 95) commitSwipe(profile.id, 'super', card);
      else { card.style.transform = ''; likeStamp.style.opacity = '0'; passStamp.style.opacity = '0'; superStamp.style.opacity = '0'; }
    });
  }

  function triggerTopSwipe(action) {
    if (!discoverProfiles.length) return;
    commitSwipe(discoverProfiles[0].id, action, $('#card-stack .swipe-card:last-child'));
  }

  async function commitSwipe(targetId, action, cardEl) {
    try {
      if (cardEl) {
        const xOut = action === 'like' ? 520 : action === 'pass' ? -520 : 0;
        const yOut = action === 'super' ? -560 : 40;
        cardEl.style.transition = 'transform 0.28s ease, opacity 0.26s ease';
        cardEl.style.transform = `translate3d(${xOut}px, ${yOut}px, 0) rotate(${action === 'like' ? 22 : action === 'pass' ? -22 : -4}deg)`;
        cardEl.style.opacity = '0';
      }
      const res = await api('/api/swipe', { method: 'POST', body: JSON.stringify({ targetId, action }) });
      currentUser = res.user;
      await new Promise((r) => setTimeout(r, cardEl ? 200 : 0));
      await refreshAllData();
      if (res.matched && res.profile) openMatchModal(res.profile);
    } catch (err) {
      showToast(err.message);
      await refreshAllData();
    }
  }

  async function undoLastSwipe() {
    try {
      const res = await api('/api/swipe/undo', { method: 'POST' });
      currentUser = res.user;
      await refreshAllData();
      if (res.restored) showToast(`Brought back ${res.restored.name}`);
    } catch (err) { showToast(err.message); }
  }

  // Likes You (blurred on Free tier!)
  function renderLikes() {
    const grid = $('#likes-grid');
    $('#likes-unlock-btn').hidden = likesUnlocked || likesProfiles.length === 0;
    $('#likes-subtitle').textContent = likesProfiles.length
      ? likesUnlocked
        ? `${likesProfiles.length} ${likesProfiles.length === 1 ? 'person' : 'people'} liked you`
        : `${likesProfiles.length} hidden admirers — upgrade to Ember Plus to reveal`
      : 'Match with more people in Discover';

    if (likesProfiles.length === 0) {
      grid.innerHTML = `<div class="center-empty">No pending likes right now. Head back to Discover!</div>`;
      return;
    }

    grid.innerHTML = likesProfiles.map((p) => {
      if (p.locked) {
        return `
          <article class="like-tile is-blurred" style="background:${p.accent};">
            <img src="${escapeHtml(p.photos[0])}" alt="Hidden admirer" onerror="this.style.visibility='hidden'" />
            <div class="like-lock-overlay">
              <strong style="font-size:0.95rem;">Someone, ${p.age}</strong>
              <span class="like-tile-meta">${escapeHtml(p.intent)} &middot; ${p.distanceKm} km</span>
              <button type="button" class="btn btn-primary btn-sm" data-unlock-likes="1">Reveal with Plus</button>
            </div>
          </article>
        `;
      }
      return `
        <article class="like-tile" style="background:${p.accent};">
          <img src="${escapeHtml(p.photos[0])}" alt="${escapeHtml(p.name)}, ${p.age}" onerror="this.style.visibility='hidden'" />
          <div class="like-tile-overlay">
            <div>
              <h3 class="like-tile-name">${escapeHtml(p.name)}, ${p.age}</h3>
              <p class="like-tile-meta">${escapeHtml(p.intent)} &middot; ${p.distanceKm} km</p>
            </div>
            <div class="like-tile-actions">
              <button type="button" class="btn btn-ghost" data-like-view="${p.id}">View</button>
              <button type="button" class="btn btn-primary" data-like-match="${p.id}">Match</button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('[data-unlock-likes]').forEach((btn) => btn.addEventListener('click', () => openPremiumModal('Upgrade to <strong>Ember Plus</strong> to reveal everyone who liked you and match instantly.')));
    grid.querySelectorAll('[data-like-view]').forEach((btn) => btn.addEventListener('click', () => openDetailModal(btn.dataset.likeView)));
    grid.querySelectorAll('[data-like-match]').forEach((btn) => btn.addEventListener('click', () => commitSwipe(btn.dataset.likeMatch, 'like', null)));
  }

  // Matches & Chat (first 3 matches clear; 4th+ blurred/locked on Free plan)
  function renderMatches() {
    const strip = $('#new-matches-strip');
    const threads = $('#chat-threads');
    const newOnly = matchesList.filter((m) => m.messageCount === 0);
    const withMessages = matchesList.filter((m) => m.messageCount > 0);
    const lockedCount = matchesList.filter((m) => m.matchLocked).length;

    strip.innerHTML = newOnly.length === 0
      ? `<span class="muted-text">Swipe right on people to get new matches here.</span>`
      : newOnly.map((m) => {
          if (m.matchLocked) {
            return `
              <button type="button" class="match-bubble is-locked" data-unlock-match="${m.id}" aria-label="Locked match — upgrade to reveal">
                <span class="match-bubble-ring">
                  <img src="${escapeHtml(m.profile.photos[0])}" alt="Locked match" onerror="this.style.visibility='hidden'" />
                  <span class="match-lock-pin" aria-hidden="true">&#128274;</span>
                </span>
                <span class="match-bubble-label">Locked</span>
              </button>
            `;
          }
          return `
            <button type="button" class="match-bubble" data-open-chat="${m.id}">
              <span class="match-bubble-ring"><img src="${escapeHtml(m.profile.photos[0])}" alt="${escapeHtml(m.profile.name)}" onerror="this.style.visibility='hidden'" /></span>
              <span>${escapeHtml(m.profile.name)}</span>
            </button>
          `;
        }).join('');

    if (matchesList.length === 0) threads.innerHTML = `<div class="center-empty">No matches yet!</div>`;
    else if (withMessages.length === 0) threads.innerHTML = lockedCount > 0
      ? `<div class="center-empty">You have ${lockedCount} locked new ${lockedCount === 1 ? 'match' : 'matches'}. Upgrade to Ember Plus to reveal and chat!</div>`
      : `<div class="center-empty">Tap a new match above to start chatting.</div>`;
    else {
      threads.innerHTML = withMessages.map((m) => {
        if (m.matchLocked) {
          return `
            <button type="button" class="thread-row is-locked" data-unlock-match="${m.id}">
              <img src="${escapeHtml(m.profile.photos[0])}" alt="Locked match" class="thread-avatar" onerror="this.style.visibility='hidden'" />
              <div class="thread-meta">
                <div class="thread-top">
                  <span class="thread-name">New Match &#128274;</span>
                </div>
                <p class="thread-preview">Upgrade to Ember Plus to view &amp; message</p>
              </div>
            </button>
          `;
        }
        const last = m.lastMessage;
        const preview = last ? (last.type === 'voice' ? 'Voice note' : last.type === 'image' ? 'Photo' : last.text) : '';
        return `
          <button type="button" class="thread-row" data-open-chat="${m.id}">
            <img src="${escapeHtml(m.profile.photos[0])}" alt="${escapeHtml(m.profile.name)}" class="thread-avatar" onerror="this.style.visibility='hidden'" />
            <div class="thread-meta">
              <div class="thread-top">
                <span class="thread-name">${escapeHtml(m.profile.name)}</span>
                <span class="thread-time">${last ? formatTime(last.ts) : ''}</span>
              </div>
              <p class="thread-preview">${last && last.from === 'me' ? 'You: ' : ''}${escapeHtml(preview)}</p>
            </div>
            ${m.unread ? '<span class="unread-dot" aria-label="Unread message"></span>' : ''}
          </button>
        `;
      }).join('');
    }

    $$('[data-open-chat]').forEach((btn) => btn.addEventListener('click', () => openChat(btn.dataset.openChat)));
    $$('[data-unlock-match]').forEach((btn) => btn.addEventListener('click', () => {
      openPremiumModal('Free accounts can view up to <strong>3 matches</strong>. Upgrade to <strong>Ember Plus</strong> to unblur new matches and message them!');
    }));
    syncPremiumUi();
  }

  async function openChat(id) {
    const matchEntry = matchesList.find((m) => m.id === id);
    if (matchEntry && matchEntry.matchLocked) {
      openPremiumModal('Free accounts can view up to <strong>3 matches</strong>. Upgrade to <strong>Ember Plus</strong> to unblur new matches and message them!');
      return;
    }
    activeChatId = id;
    if (activeView !== 'matches') switchView('matches');
    $('#chat-panel').hidden = false;
    $('#chat-typing').hidden = true;
    await loadChatThread(id, false);
    if (activeChatUnlocked) $('#chat-input').focus();
  }

  async function loadChatThread(id, silent = false) {
    try {
      const data = await api(`/api/messages/${encodeURIComponent(id)}`);
      if (activeChatId !== id) return;
      activeChatPeer = data.peer;
      activeChatMessages = data.messages || [];
      activeChatUnlocked = Boolean(data.unlocked);
      if (data.user) currentUser = data.user;
      $('#chat-peer-avatar').src = activeChatPeer.photos[0];
      $('#chat-peer-avatar').alt = activeChatPeer.name;
      $('#chat-peer-name').textContent = `${activeChatPeer.name}, ${activeChatPeer.age}`;
      $('#chat-peer-status').textContent = activeChatPeer.online ? 'Active now' : `${activeChatPeer.distanceKm} km away`;
      renderChatMessages(!silent);
      renderIcebreakers();
      syncPremiumUi();
    } catch (err) {
      if (err.status === 402 && err.data?.code === 'PAYWALL_MATCH_LIMIT') {
        $('#chat-panel').hidden = true;
        activeChatId = null;
        openPremiumModal('Free accounts can view up to <strong>3 matches</strong>. Upgrade to <strong>Ember Plus</strong> to reveal and message new matches!');
        return;
      }
      if (!silent) showToast(err.message);
    }
  }

  function renderChatMessages(scrollToBottom) {
    const container = $('#chat-messages');
    if (activeChatMessages.length === 0) {
      container.innerHTML = `<div class="chat-empty-banner">You matched with <strong>${escapeHtml(activeChatPeer?.name || '')}</strong>. Send a text, voice note, or photo!</div>`;
      return;
    }
    container.innerHTML = activeChatMessages.map((msg) => {
      let inner = '';
      if (msg.type === 'image') inner = `<img src="${escapeHtml(msg.mediaUrl)}" alt="Shared photo" class="msg-photo" />`;
      else if (msg.type === 'voice') inner = `<div class="msg-voice"><audio controls src="${escapeHtml(msg.mediaUrl)}"></audio><span class="msg-time">Voice note &middot; ${formatDuration(msg.durationSec)}</span></div>`;
      else inner = escapeHtml(msg.text);
      const tick = msg.from === 'me'
        ? `<span class="receipt-tick ${msg.readAt ? 'is-read' : ''}" title="${msg.readAt ? 'Read' : 'Sent'}">${msg.readAt ? '&#10003;&#10003;' : '&#10003;'}</span>`
        : '';
      return `<div class="msg-row ${msg.from}"><div class="msg-bubble">${inner}</div><div class="msg-meta-row"><span class="msg-time">${formatTime(msg.ts)}</span>${tick}</div></div>`;
    }).join('');
    if (scrollToBottom) container.scrollTop = container.scrollHeight;
  }

  function renderIcebreakers() {
    const row = $('#icebreakers-row');
    if (activeChatMessages.length > 0 || !activeChatUnlocked || !activeChatPeer) { row.hidden = true; return; }
    row.hidden = false;
    const openers = [`Hey ${activeChatPeer.name}, love your vibe.`, `Best spot in ${activeChatPeer.city}?`, `Drinks this week or skip straight to tacos?`];
    row.innerHTML = openers.map((t) => `<button type="button" class="icebreaker-chip" data-opener="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('');
    row.querySelectorAll('[data-opener]').forEach((b) => b.addEventListener('click', () => { $('#chat-input').value = b.dataset.opener; $('#chat-input').focus(); }));
  }

  async function sendChatPayload(payload) {
    if (!activeChatId) return;
    try {
      const res = await api(`/api/messages/${encodeURIComponent(activeChatId)}`, { method: 'POST', body: JSON.stringify(payload) });
      currentUser = res.user;
      await loadChatThread(activeChatId, false);
      const matches = await api('/api/matches');
      matchesList = matches.matches || [];
      renderMatches();
    } catch (err) {
      if (err.status === 402 || err.data?.code === 'PAYWALL_LIMIT') {
        openPremiumModal(`You&rsquo;ve reached the <strong>${err.data?.limit || 3}-person free limit</strong>. Choose Monthly, Quarterly, or Yearly to message <strong>${escapeHtml(activeChatPeer?.name || 'more matches')}</strong>.`);
      } else showToast(err.message);
    }
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read file.'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadDataUrl(dataUrl) {
    return api('/api/upload', { method: 'POST', body: JSON.stringify({ dataUrl }) });
  }

  async function startVoiceRecording() {
    if (!activeChatUnlocked) return openPremiumModal();
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return showToast('Voice recording unavailable in this browser.');
    try {
      recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunks = [];
      mediaRecorder = new MediaRecorder(recordStream);
      mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunks.push(e.data); };
      mediaRecorder.start();
      recordStartTs = Date.now();
      $('#voice-record-bar').hidden = false;
      $('#voice-timer').textContent = 'Recording 0:00';
      recordTimer = setInterval(() => { $('#voice-timer').textContent = `Recording ${formatDuration((Date.now() - recordStartTs) / 1000)}`; }, 250);
    } catch { showToast('Microphone permission denied.'); }
  }

  function stopStreamCleanup() {
    clearInterval(recordTimer); recordTimer = null;
    if (recordStream) { recordStream.getTracks().forEach((t) => t.stop()); recordStream = null; }
    $('#voice-record-bar').hidden = true;
  }

  function cancelVoiceRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') { mediaRecorder.onstop = null; mediaRecorder.stop(); }
    mediaRecorder = null; audioChunks = []; stopStreamCleanup();
  }

  function finishAndSendVoice() {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
    const durationSec = Math.max(1, Math.round((Date.now() - recordStartTs) / 1000));
    const recorder = mediaRecorder;
    recorder.onstop = async () => {
      try {
        const blob = new Blob(audioChunks, { type: recorder.mimeType || 'audio/webm' });
        const uploaded = await uploadDataUrl(await fileToDataUrl(blob));
        await sendChatPayload({ type: 'voice', mediaUrl: uploaded.url, durationSec });
      } catch (err) { showToast(err.message); }
      audioChunks = []; mediaRecorder = null;
    };
    recorder.stop();
    stopStreamCleanup();
  }

  // Profile Gallery & Interest Picker
  function renderProfileGallery() {
    const grid = $('#my-photos-grid');
    const photos = currentUser?.photos || [];
    grid.innerHTML = photos.length === 0
      ? `<span class="muted-text" style="grid-column:1/-1;">No photos yet. Upload up to 4 photos!</span>`
      : photos.map((url, i) => `
          <div class="gallery-thumb">
            <img src="${escapeHtml(url)}" alt="My photo ${i + 1}" />
            <button type="button" class="gallery-del-btn" data-del-photo="${i}" aria-label="Remove photo">&times;</button>
          </div>
        `).join('');
    grid.querySelectorAll('[data-del-photo]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.delPhoto);
        const next = photos.filter((_, i) => i !== idx);
        const res = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ photos: next }) });
        currentUser = res.user;
        syncProfileUi();
      });
    });
  }

  function renderInterestsPicker() {
    const el = $('#interests-picker');
    el.innerHTML = ALL_INTERESTS.map((tag) => {
      const active = editedInterests.includes(tag);
      return `<button type="button" class="interest-chip ${active ? 'active' : ''}" data-interest="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`;
    }).join('');
    el.querySelectorAll('[data-interest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.interest;
        if (editedInterests.includes(tag)) editedInterests = editedInterests.filter((t) => t !== tag);
        else if (editedInterests.length < 8) editedInterests.push(tag);
        else showToast('Up to 8 interests allowed.');
        renderInterestsPicker();
      });
    });
  }

  function openDetailModal(id) {
    const p = findKnownProfile(id);
    if (!p) return;
    const isMatched = matchesList.some((m) => m.id === id);
    const inDeck = discoverProfiles.some((x) => x.id === id);

    $('#detail-content').innerHTML = `
      <div class="detail-scroll">
        <img class="detail-hero-img" src="${escapeHtml(p.photos[0])}" alt="${escapeHtml(p.name)}, ${p.age}" onerror="this.style.display='none'" />
        <div class="detail-body">
          <h2>${escapeHtml(p.name)}, ${p.age}${p.verified ? ' <span class="verified-badge" title="Verified identity" aria-label="Verified"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3.2"><polyline points="20 6 9 17 4 12"></polyline></svg></span>' : ''}</h2>
          <p class="muted-text">${escapeHtml(p.job)} &middot; ${escapeHtml(p.city)} (${p.distanceKm} km away)</p>
          <p style="margin:0;line-height:1.55;">${escapeHtml(p.bio)}</p>
          <div class="detail-meta-grid">
            <div class="meta-box"><span>Looking for</span><strong>${escapeHtml(p.intent)}</strong></div>
            <div class="meta-box"><span>Status</span><strong>${p.online ? 'Active now' : 'Recently active'}</strong></div>
          </div>
          <div class="prompt-card"><p class="prompt-q">${escapeHtml(p.prompt.q)}</p><p class="prompt-a">${escapeHtml(p.prompt.a)}</p></div>
          <div class="chip-row">${(p.interests || []).map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join('')}</div>
          <div class="field-actions" style="margin-top:8px;">
            ${isMatched
              ? `<button type="button" class="btn btn-primary" id="detail-chat-btn" style="flex:1;">Message ${escapeHtml(p.name)}</button>`
              : inDeck
                ? `<button type="button" class="btn btn-ghost" id="detail-pass-btn" style="flex:1;">Pass</button><button type="button" class="btn btn-primary" id="detail-like-btn" style="flex:1;">Like ${escapeHtml(p.name)}</button>`
                : `<button type="button" class="btn btn-primary" id="detail-like-btn" style="flex:1;">Match with ${escapeHtml(p.name)}</button>`}
            <button type="button" class="btn btn-ghost-danger" id="detail-safety-btn">Safety</button>
          </div>
        </div>
      </div>
    `;
    $('#detail-modal').hidden = false;
    $('#detail-pass-btn')?.addEventListener('click', () => { closeModal('detail-modal'); commitSwipe(id, 'pass', null); });
    $('#detail-like-btn')?.addEventListener('click', () => { closeModal('detail-modal'); commitSwipe(id, 'like', null); });
    $('#detail-chat-btn')?.addEventListener('click', () => { closeModal('detail-modal'); openChat(id); });
    $('#detail-safety-btn').addEventListener('click', () => { closeModal('detail-modal'); openSafetyModal(id); });
  }

  function openMatchModal(profile) {
    pendingMatchId = profile.id;
    $('#match-name').textContent = profile.name;
    $('#match-peer-img').src = profile.photos[0];
    $('#match-peer-img').alt = profile.name;
    if (currentUser?.avatarUrl) {
      $('#match-self-img').src = currentUser.avatarUrl;
      $('#match-self-img').hidden = false;
      $('#match-self-initials').hidden = true;
    } else {
      $('#match-self-img').hidden = true;
      $('#match-self-initials').hidden = false;
      $('#match-self-initials').textContent = getInitial(currentUser?.name);
    }
    $('#match-modal').hidden = false;
  }

  function openSafetyModal(id) {
    const p = findKnownProfile(id);
    if (!p) return;
    safetyTargetId = id;
    $('#safety-subtitle').textContent = `Options for ${p.name}:`;
    $('#safety-unmatch-btn').hidden = !matchesList.some((m) => m.id === id);
    $('#safety-modal').hidden = false;
  }

  function syncFiltersUi() {
    if (!currentUser) return;
    const f = currentUser.filters;
    const rule = getGenderRuleText(currentUser.gender);
    $('#opposite-gender-banner').textContent = rule;
    $('#rail-mode-pill').textContent = currentUser.gender === 'man' ? 'Male Account · Women Only' : 'Female Account · Men Only';
    $('#filter-min-age').value = String(f.minAge);
    $('#filter-max-age').value = String(f.maxAge);
    $('#filter-age-label').textContent = `${f.minAge} – ${f.maxAge}`;
    $('#filter-distance').value = String(f.maxDistance);
    $('#filter-distance-label').textContent = `${f.maxDistance} km`;
    $('#filter-intent').value = f.intent;
    $('#filter-online-only').checked = Boolean(f.onlineOnly);
    $('#filter-verified-only').checked = Boolean(f.verifiedOnly);
    $('#discovery-summary-text').textContent = `${rule} · Ages ${f.minAge}–${f.maxAge} · Within ${f.maxDistance} km${currentUser.locationSet ? ' · GPS enabled' : ''}`;
  }

  function syncProfileUi() {
    if (!currentUser) return;
    const u = currentUser;
    editedInterests = [...(u.interests || [])];
    $('#my-profile-heading').textContent = `${u.name}, ${u.age}`;
    $('#my-profile-subheading').textContent = `${u.city || 'Nearby'} · ${u.gender === 'man' ? 'Male · Sees Women' : 'Female · Sees Men'}`;
    $('#my-profile-email').textContent = u.email;
    if (u.avatarUrl) {
      $('#my-avatar-img').src = u.avatarUrl;
      $('#my-avatar-img').hidden = false;
      $('#my-avatar-initials').hidden = true;
    } else {
      $('#my-avatar-img').hidden = true;
      $('#my-avatar-initials').hidden = false;
      $('#my-avatar-initials').textContent = getInitial(u.name);
    }
    $('#me-name').value = u.name;
    $('#me-age').value = String(u.age);
    $('#me-gender').value = u.gender;
    $('#me-intent').value = u.intent;
    $('#me-city').value = u.city;
    $('#me-job').value = u.job || '';
    $('#me-bio').value = u.bio;
    renderProfileGallery();
    renderInterestsPicker();
    syncInviteUi();
    syncKycUi();
    syncFiltersUi();
  }

  function syncInviteUi() {
    if (!currentUser) return;
    const code = currentUser.referralCode || '';
    const count = currentUser.referralCount || 0;
    const link = `${window.location.origin}/?ref=${encodeURIComponent(code)}`;
    const badge = $('#invite-count-badge');
    if (badge) badge.textContent = `${count} / 2`;
    const fill = $('#invite-progress-fill');
    if (fill) fill.style.width = `${Math.min(100, (count / 2) * 100)}%`;
    const lbl = $('#invite-code-label');
    if (lbl) lbl.textContent = `Invite link: ${link}`;
    const wa = $('#whatsapp-invite-btn');
    if (wa) {
      const msg = `Come join me on Ember (verified dating & real chats, 18+). Sign up with my invite link for a bonus Boost: ${link}`;
      wa.href = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    }
  }

  function syncKycUi() {
    if (!currentUser) return;
    const v = currentUser.verification || { status: currentUser.verified ? 'verified' : 'none' };
    const badge = $('#kyc-status-badge');
    const desc = $('#kyc-card-desc');
    const btn = $('#open-kyc-btn');
    badge.classList.remove('is-verified', 'is-pending', 'is-rejected');
    if (currentUser.verified || v.status === 'verified') {
      badge.textContent = 'Verified ✓';
      badge.classList.add('is-verified');
      desc.textContent = `Verified via ${v.docType || v.method || 'ID'}${v.maskedId ? ` (${v.maskedId})` : ''}. Blue checkmark is visible on your profile.`;
      btn.textContent = 'Re-verify';
    } else if (v.status === 'pending') {
      badge.textContent = 'Pending';
      badge.classList.add('is-pending');
      desc.textContent = `Your ${v.docType || v.method} submission is waiting for review. Raw files are private and auto-deleted afterward.`;
      btn.textContent = 'Update Submission';
    } else if (v.status === 'rejected') {
      badge.textContent = 'Retry';
      badge.classList.add('is-rejected');
      desc.textContent = v.reason || 'Submission was unclear. Please retry with good lighting.';
      btn.textContent = 'Retry Verification';
    } else {
      badge.textContent = 'Unverified';
      desc.textContent = 'Verify with a live face selfie, PAN card, or Govt ID to earn the blue checkmark badge.';
      btn.textContent = 'Verify Identity';
    }
  }

  function stopKycCamera() {
    if (kycStream) {
      kycStream.getTracks().forEach((t) => t.stop());
      kycStream = null;
    }
    const vid = $('#kyc-video');
    if (vid) { vid.srcObject = null; vid.hidden = true; }
    $('#face-oval').hidden = true;
    $('#kyc-capture-btn').hidden = true;
  }

  function updateKycModalView() {
    $$('.kyc-tab').forEach((t) => {
      const active = t.dataset.kycMethod === kycMethod;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
    const isFace = kycMethod === 'face';
    $('#kyc-face-panel').hidden = !isFace;
    $('#kyc-doc-panel').hidden = isFace;
    if (!isFace) stopKycCamera();

    if (kycMethod === 'pan') {
      $('#kyc-doctype-field').hidden = true;
      $('#kyc-id-label').textContent = 'PAN Number (stored masked)';
      $('#kyc-id-number').placeholder = 'ABCDE1234F';
      $('#kyc-doc-hint').innerHTML = 'Validated locally and stored masked (e.g. <code>XXXXXX234F</code>). Full PAN is never saved.';
    } else if (kycMethod === 'govt_id') {
      $('#kyc-doctype-field').hidden = false;
      $('#kyc-id-label').textContent = 'Last 4 digits (optional, stored masked)';
      $('#kyc-id-number').placeholder = 'e.g. 4821';
      $('#kyc-doc-hint').textContent = 'For Aadhaar, mask the first 8 digits before uploading (per UIDAI guidance).';
    }
  }

  function closeModal(id) {
    if (id === 'kyc-modal') stopKycCamera();
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }

  function switchView(view) {
    activeView = view;
    $$('.view').forEach((sec) => { sec.hidden = sec.id !== `view-${view}`; });
    $$('.nav-btn').forEach((btn) => {
      const active = btn.dataset.view === view;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    if (view !== 'matches') { $('#chat-panel').hidden = true; cancelVoiceRecording(); }
  }

  function bindEvents() {
    // Auth tabs
    $$('.auth-tab').forEach((tab) => tab.addEventListener('click', () => {
      const mode = tab.dataset.authTab;
      $$('.auth-tab').forEach((t) => { const a = t.dataset.authTab === mode; t.classList.toggle('active', a); t.setAttribute('aria-selected', String(a)); });
      $('#login-form').hidden = mode !== 'login';
      $('#signup-form').hidden = mode !== 'signup';
      $('#forgot-form').hidden = true;
      $('#auth-error').hidden = true;
    }));

    $('#open-forgot-btn').addEventListener('click', () => { $('#login-form').hidden = true; $('#forgot-form').hidden = false; $('#auth-error').hidden = true; });
    $('#back-login-btn').addEventListener('click', () => { $('#forgot-form').hidden = true; $('#login-form').hidden = false; $('#auth-error').hidden = true; });

    $('#forgot-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/forgot', { method: 'POST', body: JSON.stringify({ email: $('#forgot-email').value.trim() }) });
        $('#reset-code-stage').hidden = false;
        $('#reset-demo-code').textContent = res.demoCode ? `Demo reset code: ${res.demoCode}` : res.message;
      } catch (err) { $('#auth-error').textContent = err.message; $('#auth-error').hidden = false; }
    });

    $('#reset-confirm-btn').addEventListener('click', async () => {
      try {
        await api('/api/auth/reset', {
          method: 'POST',
          body: JSON.stringify({
            email: $('#forgot-email').value.trim(),
            code: $('#reset-code-input').value.trim(),
            newPassword: $('#reset-new-password').value
          })
        });
        showToast('Password updated! Please log in.');
        $('#forgot-form').hidden = true;
        $('#login-form').hidden = false;
      } catch (err) { $('#auth-error').textContent = err.message; $('#auth-error').hidden = false; }
    });

    $$('.gender-btn').forEach((btn) => btn.addEventListener('click', () => {
      signupGender = btn.dataset.signupGender;
      $$('.gender-btn').forEach((b) => { const a = b.dataset.signupGender === signupGender; b.classList.toggle('active', a); b.setAttribute('aria-checked', String(a)); });
    }));

    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: $('#login-email').value.trim(), password: $('#login-password').value }) });
        setToken(res.token); currentUser = res.user; showAppShell(); await refreshAllData();
      } catch (err) { $('#auth-error').textContent = err.message; $('#auth-error').hidden = false; }
    });

    $('#signup-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/signup', {
          method: 'POST',
          body: JSON.stringify({
            name: $('#signup-name').value.trim(),
            age: Number($('#signup-age').value),
            gender: signupGender,
            email: $('#signup-email').value.trim(),
            password: $('#signup-password').value,
            refCode: pendingRefCode
          })
        });
        if (res.referralApplied) {
          sessionStorage.removeItem('ember_ref_code');
          pendingRefCode = '';
        }
        setToken(res.token); currentUser = res.user; showAppShell(); await refreshAllData();
        showToast(res.referralApplied ? 'Welcome! Bonus Boost applied from invite link.' : `Welcome! ${getGenderRuleText(currentUser.gender)}`);
      } catch (err) { $('#auth-error').textContent = err.message; $('#auth-error').hidden = false; }
    });

    $('#open-waitlist-btn').addEventListener('click', () => {
      const wf = $('#waitlist-form');
      wf.hidden = !wf.hidden;
    });
    $('#waitlist-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/waitlist', {
          method: 'POST',
          body: JSON.stringify({ email: $('#wl-email').value.trim(), city: $('#wl-city').value.trim() })
        });
        const st = $('#wl-status');
        st.textContent = res.message;
        st.hidden = false;
        showToast(res.message);
      } catch (err) { showToast(err.message); }
    });
    $('#copy-invite-btn').addEventListener('click', async () => {
      if (!currentUser?.referralCode) return;
      const link = `${window.location.origin}/?ref=${encodeURIComponent(currentUser.referralCode)}`;
      try {
        await navigator.clipboard.writeText(link);
        showToast('Invite link copied!');
      } catch {
        showToast(link);
      }
    });

    $('#demo-male-btn').addEventListener('click', async () => {
      const res = await api('/api/auth/demo', { method: 'POST', body: JSON.stringify({ gender: 'man' }) });
      setToken(res.token); currentUser = res.user; showAppShell(); await refreshAllData();
      showToast('Signed in as Rohan (Male · Women only)');
    });
    $('#demo-female-btn').addEventListener('click', async () => {
      const res = await api('/api/auth/demo', { method: 'POST', body: JSON.stringify({ gender: 'woman' }) });
      setToken(res.token); currentUser = res.user; showAppShell(); await refreshAllData();
      showToast('Signed in as Priya (Female · Men only)');
    });

    $('#btn-logout').addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      setToken(''); currentUser = null; activeChatId = null; showAuthScreen();
    });

    $('#btn-delete-account').addEventListener('click', async () => {
      if (!confirm('Permanently delete your account, matches, and messages?')) return;
      await api('/api/me', { method: 'DELETE' });
      setToken(''); currentUser = null; activeChatId = null; showAuthScreen();
      showToast('Account deleted');
    });

    // Boost
    $('#header-boost-btn').addEventListener('click', async () => {
      try {
        const res = await api('/api/boost', { method: 'POST' });
        currentUser = res.user;
        syncPremiumUi();
        showToast('Profile boosted for 30 minutes!');
      } catch (err) {
        if (err.status === 402) openPremiumModal('You used your free boost. Upgrade to <strong>Ember Plus</strong> for unlimited 30-minute boosts.');
        else showToast(err.message);
      }
    });

    // Navigation & Discover
    $$('.nav-btn').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
    $('#action-undo').addEventListener('click', undoLastSwipe);
    $('#action-pass').addEventListener('click', () => triggerTopSwipe('pass'));
    $('#action-super').addEventListener('click', () => triggerTopSwipe('super'));
    $('#action-like').addEventListener('click', () => triggerTopSwipe('like'));
    $('#action-info').addEventListener('click', () => { if (discoverProfiles[0]) openDetailModal(discoverProfiles[0].id); });
    $('#likes-unlock-btn').addEventListener('click', () => openPremiumModal('Upgrade to <strong>Ember Plus</strong> to reveal everyone who liked you!'));
    $('#btn-expand-filters').addEventListener('click', () => { syncFiltersUi(); $('#filters-modal').hidden = false; });
    $('#open-filters-btn').addEventListener('click', () => { syncFiltersUi(); $('#filters-modal').hidden = false; });
    $('#profile-open-filters').addEventListener('click', () => { syncFiltersUi(); $('#filters-modal').hidden = false; });
    $('#btn-reset-swipes').addEventListener('click', async () => { const res = await api('/api/swipes/reset', { method: 'POST' }); currentUser = res.user; await refreshAllData(); showToast('Stack reset'); });

    const minAge = $('#filter-min-age');
    const maxAge = $('#filter-max-age');
    const updateAgeLabel = () => {
      let lo = Number(minAge.value), hi = Number(maxAge.value);
      if (lo > hi) { if (document.activeElement === minAge) maxAge.value = String(lo); else minAge.value = String(hi); lo = Number(minAge.value); hi = Number(maxAge.value); }
      $('#filter-age-label').textContent = `${lo} – ${hi}`;
    };
    minAge.addEventListener('input', updateAgeLabel);
    maxAge.addEventListener('input', updateAgeLabel);
    $('#filter-distance').addEventListener('input', (e) => { $('#filter-distance-label').textContent = `${e.target.value} km`; });
    $('#filters-reset-btn').addEventListener('click', async () => {
      const res = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ filters: { minAge: 18, maxAge: 45, maxDistance: 50, intent: 'any', onlineOnly: false, verifiedOnly: false } }) });
      currentUser = res.user; closeModal('filters-modal'); await refreshAllData(); showToast('Filters reset');
    });
    $('#filters-apply-btn').addEventListener('click', async () => {
      const res = await api('/api/me', {
        method: 'PATCH',
        body: JSON.stringify({ filters: { minAge: Number(minAge.value), maxAge: Number(maxAge.value), maxDistance: Number($('#filter-distance').value), intent: $('#filter-intent').value, onlineOnly: $('#filter-online-only').checked, verifiedOnly: $('#filter-verified-only').checked } })
      });
      currentUser = res.user; closeModal('filters-modal'); await refreshAllData(); showToast('Filters updated');
    });

    // Chat
    $('#chat-back-btn').addEventListener('click', async () => { cancelVoiceRecording(); $('#chat-panel').hidden = true; activeChatId = null; await refreshAllData(); });
    $('#chat-peer-info-btn').addEventListener('click', () => { if (activeChatId) openDetailModal(activeChatId); });
    $('#chat-safety-btn').addEventListener('click', () => { if (activeChatId) openSafetyModal(activeChatId); });
    $('#chat-input').addEventListener('input', () => {
      if (!activeChatId || !activeChatUnlocked || Date.now() - lastTypingSentTs < 1200) return;
      lastTypingSentTs = Date.now();
      api(`/api/typing/${encodeURIComponent(activeChatId)}`, { method: 'POST' }).catch(() => {});
    });
    $('#chat-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeChatUnlocked) return openPremiumModal();
      const input = $('#chat-input');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      await sendChatPayload({ type: 'text', text });
    });
    $('#chat-input').addEventListener('click', () => { if (activeChatId && !activeChatUnlocked) openPremiumModal(); });
    $('#chat-photo-btn').addEventListener('click', () => { if (!activeChatUnlocked) return openPremiumModal(); $('#chat-photo-input').click(); });
    $('#chat-photo-input').addEventListener('change', async (e) => {
      const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
      try { const up = await uploadDataUrl(await fileToDataUrl(file)); await sendChatPayload({ type: 'image', mediaUrl: up.url }); }
      catch (err) { showToast(err.message); }
    });
    $('#chat-voice-btn').addEventListener('click', startVoiceRecording);
    $('#voice-cancel-btn').addEventListener('click', cancelVoiceRecording);
    $('#voice-send-btn').addEventListener('click', finishAndSendVoice);

    // Profile uploads & geolocation
    $('#my-photo-upload-btn').addEventListener('click', () => $('#my-photo-input').click());
    $('#add-gallery-photo-btn').addEventListener('click', () => $('#gallery-photo-input').click());
    const handleProfilePhotoFile = async (e) => {
      const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
      try {
        const up = await uploadDataUrl(await fileToDataUrl(file));
        const nextPhotos = [up.url, ...(currentUser.photos || []).filter((p) => p !== up.url)].slice(0, 4);
        const res = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ photos: nextPhotos }) });
        currentUser = res.user; syncProfileUi(); showToast('Photo added!');
      } catch (err) { showToast(err.message); }
    };
    $('#my-photo-input').addEventListener('change', handleProfilePhotoFile);
    $('#gallery-photo-input').addEventListener('change', handleProfilePhotoFile);

    $('#use-location-btn').addEventListener('click', () => {
      if (!navigator.geolocation) return showToast('Geolocation not supported.');
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const res = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ location: { lat: pos.coords.latitude, lng: pos.coords.longitude } }) });
          currentUser = res.user; await refreshAllData(); showToast('Location saved for distance matching!');
        },
        () => showToast('Location permission denied.')
      );
    });

    $('#my-profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const prevGender = currentUser.gender;
        const res = await api('/api/me', {
          method: 'PATCH',
          body: JSON.stringify({
            name: $('#me-name').value.trim(),
            age: Number($('#me-age').value),
            gender: $('#me-gender').value,
            intent: $('#me-intent').value,
            city: $('#me-city').value.trim(),
            job: $('#me-job').value.trim(),
            bio: $('#me-bio').value.trim(),
            interests: editedInterests
          })
        });
        currentUser = res.user;
        await refreshAllData();
        const saved = $('#profile-saved-msg'); saved.hidden = false; setTimeout(() => { saved.hidden = true; }, 2000);
        if (prevGender !== currentUser.gender) showToast(getGenderRuleText(currentUser.gender));
      } catch (err) { showToast(err.message); }
    });

    $('#btn-reset-all').addEventListener('click', async () => {
      const res = await api('/api/me/reset', { method: 'POST' });
      currentUser = res.user; activeChatId = null; $('#chat-panel').hidden = true; await refreshAllData(); showToast('Account data reset');
    });

    // Premium modal
    $('#header-plan-btn').addEventListener('click', () => openPremiumModal());
    $('#matches-quota-btn').addEventListener('click', () => openPremiumModal());
    $('#chat-unlock-btn').addEventListener('click', () => openPremiumModal());
    $('#profile-upgrade-btn').addEventListener('click', () => openPremiumModal());
    $('#profile-cancel-plan-btn').addEventListener('click', async () => {
      const res = await api('/api/billing/cancel', { method: 'POST' });
      currentUser = res.user; await refreshAllData();
      if (activeChatId && !$('#chat-panel').hidden) await loadChatThread(activeChatId, true);
      showToast('Reverted to Free plan');
    });
    $$('.curr-btn').forEach((btn) => btn.addEventListener('click', () => loadPlans(btn.dataset.currency)));
    $$('.gateway-btn').forEach((btn) => btn.addEventListener('click', () => {
      selectedGateway = btn.dataset.gateway;
      if (selectedGateway === 'upi' && selectedCurrency !== 'INR') {
        loadPlans('INR');
        return;
      }
      renderPlanOptions();
    }));
    $$('.upi-app-btn').forEach((btn) => btn.addEventListener('click', () => {
      selectedUpiApp = btn.dataset.upiApp;
      renderPlanOptions();
    }));
    $('#upi-copy-vpa-btn').addEventListener('click', async () => {
      if (!currentUpiIntent?.vpa) return;
      try {
        await navigator.clipboard.writeText(currentUpiIntent.vpa);
        showToast('Merchant UPI ID copied!');
      } catch {
        showToast(currentUpiIntent.vpa);
      }
    });
    $('#upi-submit-utr-btn').addEventListener('click', async () => {
      try {
        const res = await api('/api/billing/upi/submit', {
          method: 'POST',
          body: JSON.stringify({
            plan: selectedPlan,
            app: selectedUpiApp,
            payerVpa: $('#upi-payer-vpa').value.trim(),
            utr: $('#upi-utr-input').value.trim(),
            ref: currentUpiIntent?.ref || ''
          })
        });
        if (res.status === 'pending') {
          closeModal('premium-modal');
          showToast(res.message);
        } else if (res.user) {
          currentUser = res.user;
          activeChatUnlocked = true;
          closeModal('premium-modal');
          await refreshAllData();
          showToast('Ember Plus activated!');
        }
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#premium-subscribe-btn').addEventListener('click', startCheckout);

    // Match & Safety
    $('#match-send-msg-btn').addEventListener('click', () => { closeModal('match-modal'); if (pendingMatchId) openChat(pendingMatchId); });
    $('#safety-unmatch-btn').addEventListener('click', async () => {
      if (!safetyTargetId) return;
      await api('/api/safety/unmatch', { method: 'POST', body: JSON.stringify({ targetId: safetyTargetId }) });
      if (activeChatId === safetyTargetId) { $('#chat-panel').hidden = true; activeChatId = null; }
      closeModal('safety-modal'); await refreshAllData(); showToast('Unmatched');
    });
    $('#safety-block-btn').addEventListener('click', async () => {
      if (!safetyTargetId) return;
      await api('/api/safety/block', { method: 'POST', body: JSON.stringify({ targetId: safetyTargetId }) });
      if (activeChatId === safetyTargetId) { $('#chat-panel').hidden = true; activeChatId = null; }
      closeModal('safety-modal'); await refreshAllData(); showToast('Blocked & reported to Admin queue');
    });

    $('#kyc-doc-file').addEventListener('change', async (e) => {
      const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
      kycDocDataUrl = await fileToDataUrl(file);
      $('#kyc-doc-preview').src = kycDocDataUrl;
      $('#kyc-doc-preview').hidden = false;
      $('#kyc-doc-placeholder').hidden = true;
    });

    $('#open-kyc-btn').addEventListener('click', () => {
      kycSelfieDataUrl = ''; kycDocDataUrl = '';
      $('#kyc-selfie-preview').hidden = true;
      $('#kyc-retake-btn').hidden = true;
      $('#camera-placeholder').hidden = false;
      $('#kyc-start-cam-btn').hidden = false;
      $('#kyc-doc-preview').hidden = true;
      $('#kyc-doc-placeholder').hidden = false;
      $('#kyc-id-number').value = '';
      kycMethod = 'face';
      updateKycModalView();
      $('#kyc-modal').hidden = false;
    });

    $$('.kyc-tab').forEach((t) => t.addEventListener('click', () => {
      kycMethod = t.dataset.kycMethod;
      updateKycModalView();
    }));

    $('#kyc-start-cam-btn').addEventListener('click', async () => {
      if (!navigator.mediaDevices?.getUserMedia) return showToast('Camera unavailable. Use Upload Photo instead.');
      try {
        kycStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
        const vid = $('#kyc-video');
        vid.srcObject = kycStream;
        vid.hidden = false;
        $('#face-oval').hidden = false;
        $('#camera-placeholder').hidden = true;
        $('#kyc-selfie-preview').hidden = true;
        $('#kyc-start-cam-btn').hidden = true;
        $('#kyc-capture-btn').hidden = false;
        $('#kyc-retake-btn').hidden = true;
      } catch {
        showToast('Camera permission denied. Use Upload Photo instead.');
      }
    });

    $('#kyc-capture-btn').addEventListener('click', () => {
      const vid = $('#kyc-video');
      const canvas = $('#kyc-canvas');
      canvas.width = vid.videoWidth || 640;
      canvas.height = vid.videoHeight || 480;
      const ctx = canvas.getContext('2d');
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      kycSelfieDataUrl = canvas.toDataURL('image/jpeg', 0.86);
      stopKycCamera();
      $('#kyc-selfie-preview').src = kycSelfieDataUrl;
      $('#kyc-selfie-preview').hidden = false;
      $('#kyc-retake-btn').hidden = false;
    });

    $('#kyc-retake-btn').addEventListener('click', () => {
      kycSelfieDataUrl = '';
      $('#kyc-selfie-preview').hidden = true;
      $('#kyc-retake-btn').hidden = true;
      $('#kyc-start-cam-btn').hidden = false;
      $('#camera-placeholder').hidden = false;
    });

    $('#kyc-upload-selfie-btn').addEventListener('click', () => $('#kyc-selfie-file').click());
    $('#kyc-selfie-file').addEventListener('change', async (e) => {
      const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
      stopKycCamera();
      kycSelfieDataUrl = await fileToDataUrl(file);
      $('#kyc-selfie-preview').src = kycSelfieDataUrl;
      $('#kyc-selfie-preview').hidden = false;
      $('#camera-placeholder').hidden = true;
      $('#kyc-start-cam-btn').hidden = true;
      $('#kyc-retake-btn').hidden = false;
    });

    $('#kyc-choose-doc-btn').addEventListener('click', () => $('#kyc-doc-file').click());

    $('#kyc-submit-btn').addEventListener('click', async () => {
      try {
        const res = await api('/api/verification/submit', {
          method: 'POST',
          body: JSON.stringify({
            method: kycMethod,
            docType: $('#kyc-doc-type').value,
            idNumber: $('#kyc-id-number').value.trim(),
            selfieDataUrl: kycMethod === 'face' ? kycSelfieDataUrl : '',
            docDataUrl: kycMethod !== 'face' ? kycDocDataUrl : ''
          })
        });
        currentUser = res.user;
        closeModal('kyc-modal');
        syncProfileUi();
        showToast(res.message);
      } catch (err) {
        showToast(err.message);
      }
    });

    $$('[data-close]').forEach((btn) => btn.addEventListener('click', () => closeModal(btn.dataset.close)));
    $$('.modal-backdrop').forEach((b) => b.addEventListener('click', (e) => { if (e.target === b) b.hidden = true; }));

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { $$('.modal-backdrop').forEach((m) => { if (!m.hidden) m.hidden = true; }); return; }
      if (!$('#auth-screen').hidden) return;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
      const anyModal = $$('.modal-backdrop').some((m) => !m.hidden);
      if (typing || anyModal || activeView !== 'discover') return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); triggerTopSwipe('pass'); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); triggerTopSwipe('like'); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); triggerTopSwipe('super'); }
      else if (e.key.toLowerCase() === 'z') { e.preventDefault(); undoLastSwipe(); }
      else if (e.key === ' ') { e.preventDefault(); if (discoverProfiles[0]) openDetailModal(discoverProfiles[0].id); }
    });
  }

  async function init() {
    bindEvents();
    const params = new URLSearchParams(window.location.search);
    const urlRef = params.get('ref');
    if (urlRef) {
      pendingRefCode = urlRef.trim().toUpperCase().slice(0, 12);
      sessionStorage.setItem('ember_ref_code', pendingRefCode);
    } else {
      pendingRefCode = sessionStorage.getItem('ember_ref_code') || '';
    }
    if (pendingRefCode) {
      const rb = $('#auth-ref-banner');
      rb.textContent = `Invite code ${pendingRefCode} applied — sign up for a bonus Boost!`;
      rb.hidden = false;
    }
    const stripeSession = params.get('stripe_session');
    try {
      const me = await api('/api/me');
      currentUser = me.user;
      gateways = me.gateways || gateways;
      selectedCurrency = currentUser.currency || 'INR';
      if (stripeSession) {
        try {
          const confirmed = await api('/api/billing/stripe/confirm', { method: 'POST', body: JSON.stringify({ sessionId: stripeSession }) });
          currentUser = confirmed.user;
          showToast('Stripe payment confirmed! Ember Plus active.');
        } catch (err) { showToast(err.message); }
        window.history.replaceState({}, '', window.location.pathname);
      }
      showAppShell();
      await refreshAllData();
    } catch {
      setToken('');
      showAuthScreen();
    }
  }

  init();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
})();
