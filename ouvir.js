/* ==========================================================================
   TOCATEXTO — PLAYER WEB COM PROGRESSO SALVO (web_v26_00_player_web_progresso)
   - Salva automaticamente tempo e velocidade no localStorage por pedido
   - Allowlist estrita de origem (somente R2 do TocaTexto / /entregas/)
   - Compatível com iOS Safari (pagehide + restauração pendente no canplay/play)
   - Integração com Media Session API (controles na tela de bloqueio / Bluetooth)
   ========================================================================== */
(function () {
  "use strict";

  const STORAGE_PREFIX = "tocatexto_player_v1:";
  const ALLOWED_EXACT_HOSTS = new Set([
    "06aed342bd0a8de7dae9ab592a9f0b05.r2.cloudflarestorage.com",
  ]);
  const ALLOWED_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
  const SAVE_INTERVAL_MS = 3000;
  const FINISH_THRESHOLD_S = 5;

  const $ = (id) => document.getElementById(id);

  const playerCard = $("playerCard");
  const errorCard = $("errorCard");
  const errorTitle = $("errorTitle");
  const errorDesc = $("errorDesc");
  const errorDownloadFallback = $("errorDownloadFallback");

  const engineBadge = $("engineBadge");
  const expiryBadge = $("expiryBadge");
  const audioTitle = $("audioTitle");
  const progressStatus = $("progressStatus");
  const restartBtn = $("restartBtn");
  const orderIdPill = $("orderIdPill");

  const audioEl = $("audioEl");
  const seekSlider = $("seekSlider");
  const currentTimeText = $("currentTimeText");
  const durationText = $("durationText");
  const back15Btn = $("back15Btn");
  const playPauseBtn = $("playPauseBtn");
  const fwd15Btn = $("fwd15Btn");
  const playIcon = $("playIcon");
  const pauseIcon = $("pauseIcon");
  const downloadBtn = $("downloadBtn");
  const speedBtns = Array.from(document.querySelectorAll(".speed-btn"));

  const supportsAccentColor =
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("accent-color", "auto");

  // ------------------------------------------------------------------
  // 1. VALIDAÇÃO ESTRITA DE URL (anti open-player / anti XSS)
  // ------------------------------------------------------------------
  function isAllowedAudioUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;

    // Permite amostras locais somente em ambiente de desenvolvimento (file:// ou localhost)
    const isLocalEnv =
      window.location.protocol === "file:" ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";
    if (isLocalEnv && /^amostras_vozes\/[a-z0-9_./-]+\.mp3$/i.test(trimmed)) {
      return { href: trimmed, pathname: "/" + trimmed, isLocal: true, parsed: null };
    }

    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_err) {
      return null;
    }

    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    // [web_v30_00_blindagem_seguranca] Restrito exclusivamente ao host R2 oficial (sem wildcards)
    const hostAllowed = ALLOWED_EXACT_HOSTS.has(host);
    if (!hostAllowed) return null;

    // Garante que o caminho pertence à área de entregas do bucket
    if (!parsed.pathname.includes("/entregas/")) return null;

    return { href: parsed.toString(), pathname: parsed.pathname, isLocal: false, parsed };
  }

  // ------------------------------------------------------------------
  // 2. FORMATAÇÃO E HELPERS
  // ------------------------------------------------------------------
  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "00:00";
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function parseExpiryMs(expParam, audioParsedUrl) {
    if (expParam) {
      const asNum = Number(expParam);
      if (Number.isFinite(asNum) && asNum > 1_000_000_000) {
        return asNum > 1e12 ? asNum : asNum * 1000;
      }
      const parsedDate = Date.parse(expParam);
      if (Number.isFinite(parsedDate)) return parsedDate;
    }
    // Extrai automaticamente da assinatura S3v4 (X-Amz-Date + X-Amz-Expires)
    if (audioParsedUrl) {
      const amzDate = audioParsedUrl.searchParams.get("X-Amz-Date");
      const amzExp = Number(audioParsedUrl.searchParams.get("X-Amz-Expires"));
      if (amzDate && Number.isFinite(amzExp) && amzExp > 0) {
        const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(amzDate);
        if (m) {
          const startMs = Date.UTC(
            Number(m[1]),
            Number(m[2]) - 1,
            Number(m[3]),
            Number(m[4]),
            Number(m[5]),
            Number(m[6])
          );
          return startMs + amzExp * 1000;
        }
      }
    }
    return null;
  }

  function formatShortDate(ms) {
    try {
      return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" }).format(
        new Date(ms)
      );
    } catch (_err) {
      return "";
    }
  }

  function sanitizeTitle(rawTitle, pathname) {
    if (rawTitle && rawTitle.trim()) {
      return rawTitle.trim().slice(0, 140);
    }
    if (pathname) {
      const base = decodeURIComponent(pathname.split("/").pop() || "");
      const clean = base
        .replace(/\.mp3$/i, "")
        .replace(/_TocaTexto$/i, "")
        .replace(/[_]+/g, " ")
        .trim();
      if (clean) return clean.slice(0, 140);
    }
    return "Seu Audiobook TocaTexto";
  }

  function setStatus(text, tone) {
    if (!progressStatus) return;
    progressStatus.textContent = text;
    if (tone === "warn") {
      progressStatus.dataset.tone = "warn";
      progressStatus.classList.remove("border-emerald-500/30", "bg-emerald-500/10", "text-emerald-300");
      progressStatus.classList.add("border-amber-500/35", "bg-amber-500/10", "text-amber-300");
    } else {
      delete progressStatus.dataset.tone;
      progressStatus.classList.remove("border-amber-500/35", "bg-amber-500/10", "text-amber-300");
      progressStatus.classList.add("border-emerald-500/30", "bg-emerald-500/10", "text-emerald-300");
    }
  }

  function showError(title, desc, fallbackDownloadUrl) {
    if (playerCard) playerCard.classList.add("hidden");
    if (errorCard) errorCard.classList.remove("hidden");
    if (errorTitle) errorTitle.textContent = title;
    if (errorDesc) errorDesc.textContent = desc;
    if (errorDownloadFallback && fallbackDownloadUrl) {
      errorDownloadFallback.href = fallbackDownloadUrl;
      errorDownloadFallback.classList.remove("hidden");
      errorDownloadFallback.classList.add("inline-flex");
    }
    document.title = "Áudio indisponível — TocaTexto";
  }

  function updateSliderVisual(current, duration) {
    const safeDur = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const safeCur = Number.isFinite(current) && current >= 0 ? Math.min(current, safeDur || current) : 0;
    const pct = safeDur > 0 ? Math.min(100, Math.max(0, (safeCur / safeDur) * 100)) : 0;

    seekSlider.max = safeDur > 0 ? String(safeDur) : "100";
    seekSlider.value = String(safeCur);
    seekSlider.setAttribute("aria-valuetext", `${formatTime(safeCur)} de ${formatTime(safeDur)}`);
    if (!supportsAccentColor) {
      seekSlider.style.setProperty("--progress", `${pct.toFixed(2)}%`);
    }
    currentTimeText.textContent = formatTime(safeCur);
    if (safeDur > 0) {
      durationText.textContent = formatTime(safeDur);
    }
  }

  // ------------------------------------------------------------------
  // 3. PERSISTÊNCIA DEFENSIVA NO LOCALSTORAGE
  // ------------------------------------------------------------------
  let storageAvailable = true;

  function readSavedState(storageKey) {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      return obj && typeof obj === "object" ? obj : null;
    } catch (_err) {
      storageAvailable = false;
      return null;
    }
  }

  function writeSavedState(storageKey, payload) {
    if (!storageAvailable) return false;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(payload));
      return true;
    } catch (_err) {
      storageAvailable = false;
      setStatus("Modo privado: o navegador pode não manter o progresso ao sair", "warn");
      return false;
    }
  }

  // ------------------------------------------------------------------
  // 4. INICIALIZAÇÃO A PARTIR DOS PARÂMETROS DA URL
  // ------------------------------------------------------------------
  const params = new URLSearchParams(window.location.search);
  const idPedido = (params.get("id") || "").trim().slice(0, 64);
  const motor = (params.get("m") || "xttsv2").trim().toLowerCase() === "edge" ? "edge" : "xttsv2";
  const rawAudioUrl = params.get("u") || "";
  const rawDownloadUrl = params.get("d") || "";
  const expParam = params.get("exp") || "";

  // Tema visual Solar (âmbar) ou Raio (ciano)
  document.body.dataset.engine = motor;
  if (motor === "edge" && engineBadge) {
    engineBadge.textContent = "⚡ Sintetizador Raio";
    engineBadge.classList.remove("border-amber-500/35", "bg-amber-500/10", "text-amber-300");
    engineBadge.classList.add("border-cyan-500/35", "bg-cyan-500/10", "text-cyan-300");
    playPauseBtn.classList.remove("shadow-amber-500/20");
    playPauseBtn.classList.add("shadow-cyan-500/20");
  }

  const audioInfo = isAllowedAudioUrl(rawAudioUrl);
  if (!audioInfo) {
    showError(
      "Link de áudio inválido ou incompleto",
      "Abra esta página diretamente pelo botão do e-mail enviado pelo TocaTexto para ouvir o seu audiobook."
    );
    return;
  }

  const downloadInfo = isAllowedAudioUrl(rawDownloadUrl);
  const effectiveDownloadHref = downloadInfo ? downloadInfo.href : audioInfo.href;

  const titulo = sanitizeTitle(params.get("t") || "", audioInfo.pathname);
  audioTitle.textContent = titulo;
  document.title = `${titulo} — TocaTexto`;

  if (idPedido && orderIdPill) {
    orderIdPill.textContent = idPedido;
    orderIdPill.classList.remove("hidden");
  }

  downloadBtn.href = effectiveDownloadHref;

  const expiryMs = parseExpiryMs(expParam, audioInfo.parsed);
  if (expiryMs) {
    if (Date.now() > expiryMs) {
      showError(
        "Este link temporário expirou",
        "Os links ficam disponíveis por 7 dias. Se você já baixou o MP3 ou recebeu o arquivo anexado no e-mail, ele continua disponível no seu dispositivo."
      );
      return;
    }
    const shortDate = formatShortDate(expiryMs);
    if (shortDate && expiryBadge) {
      expiryBadge.textContent = `Disponível até ${shortDate}`;
      expiryBadge.classList.remove("hidden");
    }
  }

  // Chave estável por pedido (independente da assinatura presigned na query string)
  const storageKey = idPedido
    ? `${STORAGE_PREFIX}${idPedido}`
    : `${STORAGE_PREFIX}path:${audioInfo.pathname}`;

  const saved = readSavedState(storageKey);
  if (!storageAvailable) {
    setStatus("Modo privado: o navegador pode não manter o progresso ao sair", "warn");
  }

  // Estado interno do player
  let pendingSeekSeconds = null;
  let isDraggingSeek = false;
  let lastSavedAtMs = 0;
  let activeRate = 1;

  if (saved) {
    const savedRate = Number(saved.rate);
    if (ALLOWED_RATES.includes(savedRate)) {
      activeRate = savedRate;
    }
    const savedTime = Number(saved.t);
    if (!saved.done && Number.isFinite(savedTime) && savedTime >= 2) {
      pendingSeekSeconds = savedTime;
    }
  }

  function applySpeedUI(rate) {
    activeRate = rate;
    speedBtns.forEach((btn) => {
      const btnRate = Number(btn.dataset.rate);
      btn.setAttribute("aria-pressed", btnRate === rate ? "true" : "false");
    });
    try {
      audioEl.playbackRate = rate;
    } catch (_err) {
      // ignora em navegadores antigos antes de carregar metadata
    }
  }

  function updatePlayPauseUI() {
    const playing = !audioEl.paused && !audioEl.ended;
    playIcon.classList.toggle("hidden", playing);
    pauseIcon.classList.toggle("hidden", !playing);
    playPauseBtn.setAttribute("aria-label", playing ? "Pausar audiobook" : "Reproduzir audiobook");
    if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.playbackState = playing ? "playing" : "paused";
      } catch (_err) {
        // noop
      }
    }
  }

  function syncMediaSessionPosition() {
    if (!("mediaSession" in navigator) || typeof navigator.mediaSession.setPositionState !== "function") {
      return;
    }
    const dur = audioEl.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: audioEl.playbackRate || 1,
        position: Math.min(dur, Math.max(0, audioEl.currentTime || 0)),
      });
    } catch (_err) {
      // noop
    }
  }

  function persistProgress(force, markDone) {
    const now = Date.now();
    if (!force && now - lastSavedAtMs < SAVE_INTERVAL_MS) return;

    const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
    const cur = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
    const finished = Boolean(markDone) || (dur > 10 && dur - cur <= FINISH_THRESHOLD_S);

    lastSavedAtMs = now;
    writeSavedState(storageKey, {
      t: finished ? 0 : Math.floor(cur * 10) / 10,
      dur: Math.floor(dur),
      rate: activeRate,
      done: finished,
      updatedAt: now,
    });
  }

  function applyPendingSeekIfNeeded() {
    if (pendingSeekSeconds === null) return;
    const dur = audioEl.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;

    if (pendingSeekSeconds >= dur - FINISH_THRESHOLD_S) {
      pendingSeekSeconds = null;
      return;
    }

    const target = pendingSeekSeconds;
    try {
      audioEl.currentTime = target;
      updateSliderVisual(target, dur);
      setStatus(`✓ Retomado de ${formatTime(target)}`);
      restartBtn.classList.remove("hidden");
      if (Math.abs(audioEl.currentTime - target) <= 1.5) {
        pendingSeekSeconds = null;
      }
    } catch (_err) {
      // Mantém pendingSeekSeconds para tentar novamente no canplay/play (iOS Safari)
    }
  }

  function enableControls() {
    seekSlider.disabled = false;
    back15Btn.disabled = false;
    playPauseBtn.disabled = false;
    fwd15Btn.disabled = false;
  }

  function jumpBy(deltaSeconds) {
    const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
    if (dur <= 0) return;
    pendingSeekSeconds = null;
    const next = Math.min(dur, Math.max(0, (audioEl.currentTime || 0) + deltaSeconds));
    audioEl.currentTime = next;
    updateSliderVisual(next, dur);
    persistProgress(true, false);
    syncMediaSessionPosition();
  }

  // ------------------------------------------------------------------
  // 5. EVENTOS DO ELEMENTO <AUDIO>
  // ------------------------------------------------------------------
  audioEl.addEventListener("loadedmetadata", () => {
    enableControls();
    audioEl.playbackRate = activeRate;
    updateSliderVisual(audioEl.currentTime || 0, audioEl.duration);
    applyPendingSeekIfNeeded();
    syncMediaSessionPosition();
  });

  audioEl.addEventListener("canplay", () => {
    enableControls();
    applyPendingSeekIfNeeded();
  });

  audioEl.addEventListener("play", () => {
    applyPendingSeekIfNeeded();
    audioEl.playbackRate = activeRate;
    updatePlayPauseUI();
    syncMediaSessionPosition();
  });

  audioEl.addEventListener("pause", () => {
    updatePlayPauseUI();
    persistProgress(true, false);
    syncMediaSessionPosition();
  });

  audioEl.addEventListener("timeupdate", () => {
    if (isDraggingSeek) return;
    updateSliderVisual(audioEl.currentTime, audioEl.duration);
    if (!audioEl.paused && audioEl.currentTime >= 1) {
      persistProgress(false, false);
    }
  });

  audioEl.addEventListener("seeked", () => {
    updateSliderVisual(audioEl.currentTime, audioEl.duration);
    persistProgress(true, false);
    syncMediaSessionPosition();
  });

  audioEl.addEventListener("ratechange", () => {
    persistProgress(true, false);
    syncMediaSessionPosition();
  });

  audioEl.addEventListener("ended", () => {
    updatePlayPauseUI();
    persistProgress(true, true);
    setStatus("✓ Audiobook concluído");
    restartBtn.classList.remove("hidden");
  });

  audioEl.addEventListener("error", () => {
    showError(
      "Não foi possível carregar este áudio",
      "O link temporário de 7 dias pode ter expirado ou houve uma falha de conexão. Se você já baixou o MP3 ou recebeu o anexo no e-mail, ele continua disponível no seu dispositivo.",
      effectiveDownloadHref
    );
  });

  // Garante salvamento ao trocar de aba, bloquear o celular ou fechar (inclusive iOS Safari)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && audioEl.currentTime > 0) {
      persistProgress(true, false);
    }
  });

  window.addEventListener("pagehide", () => {
    if (audioEl.currentTime > 0) {
      persistProgress(true, false);
    }
  });

  // ------------------------------------------------------------------
  // 6. CONTROLES DA INTERFACE E ATALHOS DE TECLADO
  // ------------------------------------------------------------------
  playPauseBtn.addEventListener("click", () => {
    if (audioEl.paused || audioEl.ended) {
      if (audioEl.ended) {
        audioEl.currentTime = 0;
      }
      audioEl.play().catch(() => {
        setStatus("Toque novamente em reproduzir para iniciar o áudio", "warn");
      });
    } else {
      audioEl.pause();
    }
  });

  back15Btn.addEventListener("click", () => jumpBy(-15));
  fwd15Btn.addEventListener("click", () => jumpBy(15));

  restartBtn.addEventListener("click", () => {
    pendingSeekSeconds = null;
    audioEl.currentTime = 0;
    updateSliderVisual(0, audioEl.duration);
    persistProgress(true, false);
    restartBtn.classList.add("hidden");
    setStatus("✓ Reiniciado do começo");
  });

  seekSlider.addEventListener("pointerdown", () => {
    isDraggingSeek = true;
  });

  seekSlider.addEventListener("input", () => {
    const val = Number(seekSlider.value);
    if (Number.isFinite(val)) {
      updateSliderVisual(val, audioEl.duration);
    }
  });

  seekSlider.addEventListener("change", () => {
    isDraggingSeek = false;
    pendingSeekSeconds = null;
    const val = Number(seekSlider.value);
    if (Number.isFinite(val) && Number.isFinite(audioEl.duration)) {
      audioEl.currentTime = Math.min(audioEl.duration, Math.max(0, val));
      persistProgress(true, false);
      syncMediaSessionPosition();
    }
  });

  seekSlider.addEventListener("pointerup", () => {
    isDraggingSeek = false;
  });

  speedBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const rate = Number(btn.dataset.rate);
      if (!ALLOWED_RATES.includes(rate)) return;
      applySpeedUI(rate);
      persistProgress(true, false);
    });
  });

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === " " && tag === "BUTTON") return;

    if (e.key === " " || e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (!playPauseBtn.disabled) playPauseBtn.click();
    } else if (e.key === "ArrowLeft" || e.key.toLowerCase() === "j") {
      e.preventDefault();
      if (!back15Btn.disabled) jumpBy(-15);
    } else if (e.key === "ArrowRight" || e.key.toLowerCase() === "l") {
      e.preventDefault();
      if (!fwd15Btn.disabled) jumpBy(15);
    }
  });

  // ------------------------------------------------------------------
  // 7. MEDIA SESSION API (TELA DE BLOQUEIO E FONES BLUETOOTH)
  // ------------------------------------------------------------------
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: titulo,
        artist: "TocaTexto",
        album: motor === "edge" ? "Sintetizador Raio" : "Sintetizador Solar",
      });
      navigator.mediaSession.setActionHandler("play", () => audioEl.play().catch(() => {}));
      navigator.mediaSession.setActionHandler("pause", () => audioEl.pause());
      navigator.mediaSession.setActionHandler("seekbackward", (d) =>
        jumpBy(-(d && d.seekOffset ? d.seekOffset : 15))
      );
      navigator.mediaSession.setActionHandler("seekforward", (d) =>
        jumpBy(d && d.seekOffset ? d.seekOffset : 15)
      );
      navigator.mediaSession.setActionHandler("seekto", (d) => {
        if (d && Number.isFinite(d.seekTime)) {
          pendingSeekSeconds = null;
          audioEl.currentTime = Math.max(0, d.seekTime);
          persistProgress(true, false);
          syncMediaSessionPosition();
        }
      });
    } catch (_err) {
      // ignora em navegadores com implementação parcial
    }
  }

  // ------------------------------------------------------------------
  // 8. DISPARA CARREGAMENTO DO ÁUDIO
  // ------------------------------------------------------------------
  applySpeedUI(activeRate);
  if (pendingSeekSeconds !== null) {
    setStatus(`✓ Retomará de ${formatTime(pendingSeekSeconds)}`);
    restartBtn.classList.remove("hidden");
  }
  audioEl.src = audioInfo.href;
  audioEl.load();
})();
