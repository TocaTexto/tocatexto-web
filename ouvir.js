/* ==========================================================================
   TOCATEXTO — PLAYER WEB COM PLAYLIST, PROGRESSO POR FAIXA E ZIP NO NAVEGADOR
   (web_v33_00_player_playlist_zip)
   - Modo faixa única (?u=...) 100% retrocompatível + correção de colisão de chave
   - Modo playlist (?p=<playlist.json>) com autoplay contínuo e memória por faixa
   - Gerador de ZIP client-side (STORE sem compressão, UTF-8 + CRC-32) sem duplicar ZIP no R2
   - Allowlist estrita de origem (somente R2 do TocaTexto / /entregas/)
   - Compatível com iOS Safari e Media Session API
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
  const MOBILE_ZIP_WARN_BYTES = 280 * 1024 * 1024; // 280 MB

  const $ = (id) => document.getElementById(id);

  const playerCard = $("playerCard");
  const errorCard = $("errorCard");
  const errorTitle = $("errorTitle");
  const errorDesc = $("errorDesc");
  const errorDownloadFallback = $("errorDownloadFallback");

  const engineBadge = $("engineBadge");
  const expiryBadge = $("expiryBadge");
  const audioTitle = $("audioTitle");
  const trackSubtitle = $("trackSubtitle");
  const progressStatus = $("progressStatus");
  const restartBtn = $("restartBtn");
  const orderIdPill = $("orderIdPill");

  const audioEl = $("audioEl");
  const seekSlider = $("seekSlider");
  const currentTimeText = $("currentTimeText");
  const durationText = $("durationText");
  const prevTrackBtn = $("prevTrackBtn");
  const back15Btn = $("back15Btn");
  const playPauseBtn = $("playPauseBtn");
  const fwd15Btn = $("fwd15Btn");
  const nextTrackBtn = $("nextTrackBtn");
  const playIcon = $("playIcon");
  const pauseIcon = $("pauseIcon");
  const downloadBtn = $("downloadBtn");
  const downloadBtnText = $("downloadBtnText");
  const downloadZipBtn = $("downloadZipBtn");
  const downloadZipBtnText = $("downloadZipBtnText");
  const zipProgressBox = $("zipProgressBox");
  const zipProgressText = $("zipProgressText");
  const zipProgressPct = $("zipProgressPct");
  const zipProgressBar = $("zipProgressBar");
  const playlistSection = $("playlistSection");
  const playlistHeading = $("playlistHeading");
  const autoplayToggle = $("autoplayToggle");
  const playlistList = $("playlistList");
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
    if (isLocalEnv && /^amostras_vozes\/[a-z0-9_./-]+\.(mp3|json)$/i.test(trimmed)) {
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
    if (!ALLOWED_EXACT_HOSTS.has(host)) return null;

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

  function formatBytesMB(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "";
    const mb = bytes / (1024 * 1024);
    return mb >= 10 ? `${mb.toFixed(0)} MB` : `${mb.toFixed(1)} MB`;
  }

  function parseExpiryMs(expParam, parsedUrl) {
    if (expParam) {
      const asNum = Number(expParam);
      if (Number.isFinite(asNum) && asNum > 1_000_000_000) {
        return asNum > 1e12 ? asNum : asNum * 1000;
      }
      const parsedDate = Date.parse(expParam);
      if (Number.isFinite(parsedDate)) return parsedDate;
    }
    if (parsedUrl) {
      const amzDate = parsedUrl.searchParams.get("X-Amz-Date");
      const amzExp = Number(parsedUrl.searchParams.get("X-Amz-Expires"));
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
    } else {
      durationText.textContent = "--:--";
    }
  }

  // ------------------------------------------------------------------
  // 3. GERADOR DE ZIP CLIENT-SIDE (STORE / SEM COMPRESSÃO, UTF-8 + CRC-32)
  // ------------------------------------------------------------------
  const CRC32_TABLE = (function () {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  function crc32Bytes(u8) {
    let crc = 0xffffffff;
    for (let i = 0; i < u8.length; i++) {
      crc = CRC32_TABLE[(crc ^ u8[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZipStoreBlob(entries) {
    // entries: Array<{ name: string, data: Uint8Array }>
    const encoder = new TextEncoder();
    const now = new Date();
    const dosTime =
      ((now.getHours() & 0x1f) << 11) |
      ((now.getMinutes() & 0x3f) << 5) |
      ((now.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
      (((now.getMonth() + 1) & 0x0f) << 5) |
      (now.getDate() & 0x1f);

    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (let i = 0; i < entries.length; i++) {
      const cleanName = String(entries[i].name || `faixa_${i + 1}.mp3`).replace(/^\/+/, "");
      const nameBytes = encoder.encode(cleanName);
      const data = entries[i].data instanceof Uint8Array ? entries[i].data : new Uint8Array(entries[i].data);
      const crc = crc32Bytes(data);
      const size = data.length;

      // Local File Header (30 bytes + name)
      const lfh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lfh.buffer);
      lv.setUint32(0, 0x04034b50, true); // signature
      lv.setUint16(4, 20, true);         // version needed (2.0)
      lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
      lv.setUint16(8, 0, true);          // method 0 = STORE
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);         // extra len
      lfh.set(nameBytes, 30);

      localParts.push(lfh, data);

      // Central Directory Header (46 bytes + name)
      const cdh = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(cdh.buffer);
      cv.setUint32(0, 0x02014b50, true); // signature
      cv.setUint16(4, 20, true);         // version made by
      cv.setUint16(6, 20, true);         // version needed
      cv.setUint16(8, 0x0800, true);     // UTF-8 flag
      cv.setUint16(10, 0, true);         // method STORE
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);         // extra len
      cv.setUint16(32, 0, true);         // comment len
      cv.setUint16(34, 0, true);         // disk number
      cv.setUint16(36, 0, true);         // internal attrs
      cv.setUint32(38, 0, true);         // external attrs
      cv.setUint32(42, offset, true);    // relative offset of local header
      cdh.set(nameBytes, 46);

      centralParts.push(cdh);
      offset += lfh.length + size;
    }

    let centralSize = 0;
    for (let i = 0; i < centralParts.length; i++) {
      centralSize += centralParts[i].length;
    }

    // End of Central Directory (22 bytes)
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, eocd], { type: "application/zip" });
  }

  // ------------------------------------------------------------------
  // 4. PERSISTÊNCIA DEFENSIVA NO LOCALSTORAGE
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
  // 5. INICIALIZAÇÃO A PARTIR DOS PARÂMETROS DA URL
  // ------------------------------------------------------------------
  const params = new URLSearchParams(window.location.search);
  const idPedido = (params.get("id") || "").trim().slice(0, 64);
  const motor = (params.get("m") || "xttsv2").trim().toLowerCase() === "edge" ? "edge" : "xttsv2";
  const rawPlaylistUrl = params.get("p") || "";
  const rawAudioUrl = params.get("u") || "";
  const rawDownloadUrl = params.get("d") || "";
  const expParam = params.get("exp") || "";
  const requestedTrackParam = Number(params.get("track") || 0);
  const requestedAction = (params.get("acao") || "").trim().toLowerCase();

  // Tema visual Solar (âmbar) ou Raio (ciano)
  document.body.dataset.engine = motor;
  if (motor === "edge" && engineBadge) {
    engineBadge.textContent = "⚡ Sintetizador Raio";
    engineBadge.classList.remove("border-amber-500/35", "bg-amber-500/10", "text-amber-300");
    engineBadge.classList.add("border-cyan-500/35", "bg-cyan-500/10", "text-cyan-300");
    playPauseBtn.classList.remove("shadow-amber-500/20");
    playPauseBtn.classList.add("shadow-cyan-500/20");
  }

  if (idPedido && orderIdPill) {
    orderIdPill.textContent = idPedido;
    orderIdPill.classList.remove("hidden");
  }

  // Estado unificado do player (funciona para 1 faixa ou N faixas)
  let tracks = []; // Array<{ indice, titulo, grupo, arquivo, tamanho_bytes, streamHref, downloadHref, pathname, storageKey, legacyKey? }>
  let currentTrackIndex = 0;
  let isPlaylistMode = false;
  let albumTitle = "Seu Audiobook TocaTexto";
  let zipFileName = "Audiobook_TocaTexto.zip";
  let totalPlaylistBytes = 0;
  let metaStorageKey = idPedido ? `${STORAGE_PREFIX}${idPedido}:meta` : "";

  let pendingSeekSeconds = null;
  let isDraggingSeek = false;
  let lastSavedAtMs = 0;
  let activeRate = 1;
  let autoAdvance = true;
  let zipInProgress = false;

  function applySpeedUI(rate) {
    activeRate = rate;
    speedBtns.forEach((btn) => {
      const btnRate = Number(btn.dataset.rate);
      btn.setAttribute("aria-pressed", btnRate === rate ? "true" : "false");
    });
    try {
      audioEl.playbackRate = rate;
    } catch (_err) {
      // ignora antes de carregar metadata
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

  function syncMediaSessionMetadata() {
    if (!("mediaSession" in navigator)) return;
    const tr = tracks[currentTrackIndex];
    if (!tr) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: tr.titulo || albumTitle,
        artist: isPlaylistMode ? albumTitle : "TocaTexto",
        album: motor === "edge" ? "Sintetizador Raio" : "Sintetizador Solar",
      });
    } catch (_err) {
      // noop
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

  function savePlaylistMeta() {
    if (!metaStorageKey) return;
    writeSavedState(metaStorageKey, {
      lastTrack: currentTrackIndex,
      rate: activeRate,
      autoplay: autoAdvance,
      updatedAt: Date.now(),
    });
  }

  function getTrackSavedState(tr) {
    if (!tr) return null;
    const saved = readSavedState(tr.storageKey);
    if (saved) return saved;
    if (tr.legacyKey) return readSavedState(tr.legacyKey);
    return null;
  }

  function persistProgress(force, markDone) {
    const tr = tracks[currentTrackIndex];
    if (!tr) return;
    const now = Date.now();
    if (!force && now - lastSavedAtMs < SAVE_INTERVAL_MS) return;

    const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
    const cur = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
    const finished = Boolean(markDone) || (dur > 10 && dur - cur <= FINISH_THRESHOLD_S);

    lastSavedAtMs = now;
    writeSavedState(tr.storageKey, {
      t: finished ? 0 : Math.floor(cur * 10) / 10,
      dur: Math.floor(dur),
      rate: activeRate,
      done: finished,
      updatedAt: now,
    });
    if (isPlaylistMode) {
      savePlaylistMeta();
      refreshPlaylistItemBadge(currentTrackIndex);
    }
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
    updatePrevNextButtons();
  }

  function updatePrevNextButtons() {
    if (!isPlaylistMode) return;
    if (prevTrackBtn) prevTrackBtn.disabled = currentTrackIndex <= 0;
    if (nextTrackBtn) nextTrackBtn.disabled = currentTrackIndex >= tracks.length - 1;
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
  // 6. RENDERIZAÇÃO E NAVEGAÇÃO DA PLAYLIST
  // ------------------------------------------------------------------
  function getTrackBadgeText(idx) {
    if (idx === currentTrackIndex) {
      return !audioEl.paused && !audioEl.ended ? "▶ Tocando" : "● Atual";
    }
    const saved = getTrackSavedState(tracks[idx]);
    if (saved) {
      if (saved.done) return "✓ Concluído";
      if (Number.isFinite(Number(saved.t)) && Number(saved.t) >= 2) {
        return `⏸ ${formatTime(Number(saved.t))}`;
      }
    }
    return formatBytesMB(tracks[idx].tamanho_bytes);
  }

  function refreshPlaylistItemBadge(idx) {
    if (!playlistList) return;
    const li = playlistList.querySelector(`[data-track-index="${idx}"]`);
    if (!li) return;
    li.setAttribute("aria-current", idx === currentTrackIndex ? "true" : "false");
    const badge = li.querySelector(".track-badge");
    if (badge) {
      badge.textContent = getTrackBadgeText(idx);
    }
  }

  function renderPlaylistUI() {
    if (!playlistList || !playlistSection) return;
    playlistList.innerHTML = "";
    playlistHeading.textContent = `Capítulos / Arquivos (${tracks.length})`;

    const gruposDistintos = new Set(tracks.map((t) => t.grupo).filter(Boolean));
    const mostrarGrupo = gruposDistintos.size > 1;

    tracks.forEach((tr, idx) => {
      const li = document.createElement("li");
      li.dataset.trackIndex = String(idx);
      li.setAttribute("aria-current", idx === currentTrackIndex ? "true" : "false");
      li.className =
        "playlist-item flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/65 px-3 py-2.5 text-left";

      const playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none";
      playBtn.addEventListener("click", () => {
        if (idx === currentTrackIndex) {
          playPauseBtn.click();
        } else {
          selectTrack(idx, true);
        }
      });

      const numSpan = document.createElement("span");
      numSpan.className = "font-mono text-[11px] font-bold text-slate-400 player-text-secondary shrink-0";
      numSpan.textContent = String(idx + 1).padStart(2, "0");

      const textWrap = document.createElement("span");
      textWrap.className = "min-w-0 flex-1";

      const titleSpan = document.createElement("span");
      titleSpan.className = "block truncate text-xs font-semibold text-slate-100 player-text-primary";
      titleSpan.textContent = tr.titulo;
      textWrap.appendChild(titleSpan);

      if (mostrarGrupo && tr.grupo) {
        const grpSpan = document.createElement("span");
        grpSpan.className = "block truncate text-[10px] text-slate-400 player-text-secondary";
        grpSpan.textContent = tr.grupo;
        textWrap.appendChild(grpSpan);
      }

      playBtn.appendChild(numSpan);
      playBtn.appendChild(textWrap);

      const rightWrap = document.createElement("div");
      rightWrap.className = "flex shrink-0 items-center gap-2";

      const badge = document.createElement("span");
      badge.className = "track-badge font-mono text-[10px] font-semibold text-slate-400 player-text-secondary";
      badge.textContent = getTrackBadgeText(idx);

      const dlLink = document.createElement("a");
      dlLink.href = tr.downloadHref;
      dlLink.rel = "noopener noreferrer";
      dlLink.title = `Baixar ${tr.titulo}`;
      dlLink.setAttribute("aria-label", `Baixar MP3: ${tr.titulo}`);
      dlLink.className =
        "inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700/80 bg-slate-900/90 text-xs text-slate-200 transition hover:border-amber-400/70 player-surface-soft";
      dlLink.textContent = "⬇️";

      rightWrap.appendChild(badge);
      rightWrap.appendChild(dlLink);

      li.appendChild(playBtn);
      li.appendChild(rightWrap);
      playlistList.appendChild(li);
    });

    playlistSection.classList.remove("hidden");
  }

  function selectTrack(idx, shouldAutoPlay) {
    if (idx < 0 || idx >= tracks.length) return;
    const prevIdx = currentTrackIndex;
    if (tracks[prevIdx] && audioEl.currentTime > 0 && prevIdx !== idx) {
      persistProgress(true, false);
    }

    currentTrackIndex = idx;
    const tr = tracks[idx];
    pendingSeekSeconds = null;

    if (isPlaylistMode) {
      audioTitle.textContent = tr.titulo;
      const partesSub = [`Faixa ${idx + 1} de ${tracks.length}`];
      if (tr.grupo) partesSub.push(tr.grupo);
      if (albumTitle && albumTitle !== tr.titulo) partesSub.push(albumTitle);
      if (trackSubtitle) {
        trackSubtitle.textContent = partesSub.join(" · ");
        trackSubtitle.classList.remove("hidden");
      }
      document.title = `${tr.titulo} (${idx + 1}/${tracks.length}) — TocaTexto`;
      if (downloadBtnText) downloadBtnText.textContent = "Baixar esta faixa";
    } else {
      audioTitle.textContent = tr.titulo;
      document.title = `${tr.titulo} — TocaTexto`;
      if (downloadBtnText) downloadBtnText.textContent = "Baixar arquivo MP3";
    }

    downloadBtn.href = tr.downloadHref;

    const saved = getTrackSavedState(tr);
    if (saved) {
      if (!isPlaylistMode) {
        const savedRate = Number(saved.rate);
        if (ALLOWED_RATES.includes(savedRate)) {
          activeRate = savedRate;
        }
      }
      const savedTime = Number(saved.t);
      if (!saved.done && Number.isFinite(savedTime) && savedTime >= 2) {
        pendingSeekSeconds = savedTime;
      }
    }

    updateSliderVisual(0, 0);
    restartBtn.classList.add("hidden");
    if (pendingSeekSeconds !== null) {
      setStatus(`✓ Retomará de ${formatTime(pendingSeekSeconds)}`);
      restartBtn.classList.remove("hidden");
    } else if (storageAvailable) {
      setStatus("✓ Progresso salvo automaticamente neste navegador");
    }

    applySpeedUI(activeRate);
    syncMediaSessionMetadata();
    updatePrevNextButtons();

    if (isPlaylistMode) {
      savePlaylistMeta();
      refreshPlaylistItemBadge(prevIdx);
      refreshPlaylistItemBadge(idx);
    }

    audioEl.src = tr.streamHref;
    audioEl.load();

    if (shouldAutoPlay) {
      audioEl.play().catch(() => {
        setStatus("Toque em reproduzir para iniciar esta faixa", "warn");
      });
    }
  }

  // ------------------------------------------------------------------
  // 7. DOWNLOAD EM ZIP NO NAVEGADOR (SEM DUPLICAR ZIP NO R2)
  // ------------------------------------------------------------------
  function setZipProgressUI(visible, text, ratio) {
    if (!zipProgressBox) return;
    zipProgressBox.classList.toggle("hidden", !visible);
    if (!visible) return;
    const clamped = Math.min(1, Math.max(0, Number(ratio) || 0));
    if (zipProgressText) zipProgressText.textContent = text;
    if (zipProgressPct) zipProgressPct.textContent = `${Math.round(clamped * 100)}%`;
    if (zipProgressBar) zipProgressBar.style.transform = `scaleX(${clamped.toFixed(4)})`;
  }

  async function iniciarDownloadZipNavegador() {
    if (!isPlaylistMode || !tracks.length || zipInProgress) return;

    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    if (isMobile && totalPlaylistBytes > MOBILE_ZIP_WARN_BYTES) {
      const mbStr = formatBytesMB(totalPlaylistBytes);
      const ok = window.confirm(
        `Este pacote tem aproximadamente ${mbStr}. No celular, montar um ZIP muito grande na memória pode ser lento. Deseja continuar? (Você também pode baixar cada capítulo individualmente clicando em ⬇️ na lista abaixo.)`
      );
      if (!ok) return;
    }

    zipInProgress = true;
    if (downloadZipBtn) downloadZipBtn.disabled = true;
    if (downloadZipBtnText) downloadZipBtnText.textContent = "Montando ZIP...";
    setZipProgressUI(true, `Preparando 0 de ${tracks.length} faixas...`, 0.02);

    const entries = [];
    const nomesUsados = new Set();
    const gruposDistintos = new Set(tracks.map((t) => t.grupo).filter(Boolean));
    const usarSubpasta = gruposDistintos.size > 1;

    try {
      for (let i = 0; i < tracks.length; i++) {
        const tr = tracks[i];
        setZipProgressUI(
          true,
          `Baixando faixa ${i + 1} de ${tracks.length}: ${tr.titulo.slice(0, 42)}`,
          i / tracks.length
        );
        const resp = await fetch(tr.streamHref, { mode: "cors", credentials: "omit" });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} ao baixar faixa ${i + 1}`);
        }
        const buf = await resp.arrayBuffer();
        let entryName = tr.arquivo || `${String(i + 1).padStart(2, "0")} - ${tr.titulo}.mp3`;
        if (usarSubpasta && tr.grupo && !entryName.includes("/")) {
          entryName = `${tr.grupo}/${entryName}`;
        }
        if (nomesUsados.has(entryName.toLowerCase())) {
          entryName = `${String(i + 1).padStart(2, "0")}_${entryName}`;
        }
        nomesUsados.add(entryName.toLowerCase());
        entries.push({ name: entryName, data: new Uint8Array(buf) });
      }

      setZipProgressUI(true, "Empacotando arquivo ZIP...", 0.96);
      const zipBlob = buildZipStoreBlob(entries);
      const blobUrl = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = zipFileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);

      setZipProgressUI(true, `✓ ZIP pronto (${tracks.length} faixas)! Download iniciado.`, 1);
      setTimeout(() => setZipProgressUI(false, "", 0), 6000);
    } catch (err) {
      setZipProgressUI(
        true,
        `Não foi possível montar o ZIP automaticamente (${err && err.message ? err.message : "erro de rede"}). Você pode baixar cada faixa pelo botão ⬇️ na lista.`,
        0
      );
    } finally {
      zipInProgress = false;
      if (downloadZipBtn) downloadZipBtn.disabled = false;
      if (downloadZipBtnText) downloadZipBtnText.textContent = "Baixar tudo em ZIP";
    }
  }

  // ------------------------------------------------------------------
  // 8. EVENTOS DO ELEMENTO <AUDIO> E CONTROLES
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
    if (isPlaylistMode) refreshPlaylistItemBadge(currentTrackIndex);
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
    if (isPlaylistMode && autoAdvance && currentTrackIndex < tracks.length - 1) {
      setStatus(`✓ Avançando para faixa ${currentTrackIndex + 2} de ${tracks.length}...`);
      selectTrack(currentTrackIndex + 1, true);
      return;
    }
    setStatus(isPlaylistMode ? "✓ Todas as faixas concluídas" : "✓ Audiobook concluído");
    restartBtn.classList.remove("hidden");
  });

  audioEl.addEventListener("error", () => {
    const tr = tracks[currentTrackIndex];
    showError(
      "Não foi possível carregar este áudio",
      "O link temporário de 7 dias pode ter expirado ou houve uma falha de conexão. Se você já baixou o MP3 ou recebeu o anexo no e-mail, ele continua disponível no seu dispositivo.",
      tr ? tr.downloadHref : ""
    );
  });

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

  playPauseBtn.addEventListener("click", () => {
    if (audioEl.paused || audioEl.ended) {
      if (audioEl.ended) audioEl.currentTime = 0;
      audioEl.play().catch(() => {
        setStatus("Toque novamente em reproduzir para iniciar o áudio", "warn");
      });
    } else {
      audioEl.pause();
    }
  });

  back15Btn.addEventListener("click", () => jumpBy(-15));
  fwd15Btn.addEventListener("click", () => jumpBy(15));
  if (prevTrackBtn) {
    prevTrackBtn.addEventListener("click", () => {
      if (currentTrackIndex > 0) selectTrack(currentTrackIndex - 1, !audioEl.paused);
    });
  }
  if (nextTrackBtn) {
    nextTrackBtn.addEventListener("click", () => {
      if (currentTrackIndex < tracks.length - 1) selectTrack(currentTrackIndex + 1, !audioEl.paused);
    });
  }
  if (downloadZipBtn) {
    downloadZipBtn.addEventListener("click", iniciarDownloadZipNavegador);
  }
  if (autoplayToggle) {
    autoplayToggle.addEventListener("change", () => {
      autoAdvance = Boolean(autoplayToggle.checked);
      savePlaylistMeta();
    });
  }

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

  if ("mediaSession" in navigator) {
    try {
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
      navigator.mediaSession.setActionHandler("previoustrack", () => {
        if (isPlaylistMode && currentTrackIndex > 0) selectTrack(currentTrackIndex - 1, true);
      });
      navigator.mediaSession.setActionHandler("nexttrack", () => {
        if (isPlaylistMode && currentTrackIndex < tracks.length - 1) selectTrack(currentTrackIndex + 1, true);
      });
    } catch (_err) {
      // ignora em navegadores com implementação parcial
    }
  }

  // ------------------------------------------------------------------
  // 9. BOOTSTRAP: MODO PLAYLIST (?p=...) OU MODO FAIXA ÚNICA (?u=...)
  // ------------------------------------------------------------------
  function applyExpiryCheck(expVal, parsedUrl) {
    const expiryMs = parseExpiryMs(expVal, parsedUrl);
    if (!expiryMs) return true;
    if (Date.now() > expiryMs) {
      showError(
        "Este link temporário expirou",
        "Os links ficam disponíveis por 7 dias. Se você já baixou o MP3 ou recebeu o arquivo anexado no e-mail, ele continua disponível no seu dispositivo."
      );
      return false;
    }
    const shortDate = formatShortDate(expiryMs);
    if (shortDate && expiryBadge) {
      expiryBadge.textContent = `Disponível até ${shortDate}`;
      expiryBadge.classList.remove("hidden");
    }
    return true;
  }

  async function initPlaylistMode(playlistInfo) {
    if (!applyExpiryCheck(expParam, playlistInfo.parsed)) return;
    setStatus("Carregando capítulos...");

    let data;
    try {
      const resp = await fetch(playlistInfo.href, { mode: "cors", credentials: "omit" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      data = await resp.json();
    } catch (_err) {
      showError(
        "Não foi possível carregar a lista de capítulos",
        "O link temporário de 7 dias pode ter expirado ou houve uma falha de conexão."
      );
      return;
    }

    const rawTracks = Array.isArray(data && data.faixas) ? data.faixas : [];
    const validated = [];
    for (let i = 0; i < rawTracks.length; i++) {
      const item = rawTracks[i] || {};
      const sInfo = isAllowedAudioUrl(item.u || "");
      if (!sInfo) continue;
      const dInfo = isAllowedAudioUrl(item.d || "");
      const idx = Number(item.indice) || (validated.length + 1);
      const tTitle = sanitizeTitle(item.titulo || "", sInfo.pathname);
      validated.push({
        indice: idx,
        titulo: tTitle,
        grupo: String(item.grupo || "").trim().slice(0, 120),
        arquivo: String(item.arquivo || `${String(idx).padStart(2, "0")} - ${tTitle}.mp3`).trim(),
        tamanho_bytes: Number(item.tamanho_bytes) || 0,
        streamHref: sInfo.href,
        downloadHref: dInfo ? dInfo.href : sInfo.href,
        pathname: sInfo.pathname,
        storageKey: idPedido
          ? `${STORAGE_PREFIX}${idPedido}:track:${idx}`
          : `${STORAGE_PREFIX}path:${sInfo.pathname}`,
      });
    }

    if (!validated.length) {
      showError(
        "Playlist vazia ou inválida",
        "Não foi possível localizar faixas válidas neste link."
      );
      return;
    }

    tracks = validated;
    isPlaylistMode = tracks.length > 1;
    albumTitle = sanitizeTitle(data.titulo || params.get("t") || "", "");
    zipFileName = String(data.nome_zip || `${albumTitle.replace(/[^a-zA-Z0-9_-]+/g, "_")}_TocaTexto.zip`);
    totalPlaylistBytes =
      Number(data.total_bytes) || tracks.reduce((acc, t) => acc + (t.tamanho_bytes || 0), 0);

    if (!expParam && data.expira_ts) {
      if (!applyExpiryCheck(String(data.expira_ts), null)) return;
    }

    const savedMeta = metaStorageKey ? readSavedState(metaStorageKey) : null;
    if (savedMeta) {
      const savedRate = Number(savedMeta.rate);
      if (ALLOWED_RATES.includes(savedRate)) activeRate = savedRate;
      if (typeof savedMeta.autoplay === "boolean") {
        autoAdvance = savedMeta.autoplay;
        if (autoplayToggle) autoplayToggle.checked = autoAdvance;
      }
    }

    if (isPlaylistMode) {
      if (prevTrackBtn) {
        prevTrackBtn.classList.remove("hidden");
        prevTrackBtn.classList.add("inline-flex");
      }
      if (nextTrackBtn) {
        nextTrackBtn.classList.remove("hidden");
        nextTrackBtn.classList.add("inline-flex");
      }
      if (downloadZipBtn) {
        downloadZipBtn.classList.remove("hidden");
        downloadZipBtn.classList.add("inline-flex");
      }
      renderPlaylistUI();
    }

    let initialIdx = 0;
    if (Number.isInteger(requestedTrackParam) && requestedTrackParam >= 1 && requestedTrackParam <= tracks.length) {
      initialIdx = requestedTrackParam - 1;
    } else if (savedMeta && Number.isInteger(savedMeta.lastTrack) && savedMeta.lastTrack >= 0 && savedMeta.lastTrack < tracks.length) {
      initialIdx = savedMeta.lastTrack;
    }

    selectTrack(initialIdx, false);

    if (requestedAction === "zip" && isPlaylistMode) {
      iniciarDownloadZipNavegador();
    }
  }

  function initSingleMode(audioInfo) {
    if (!applyExpiryCheck(expParam, audioInfo.parsed)) return;
    const downloadInfo = isAllowedAudioUrl(rawDownloadUrl);
    const effectiveDownloadHref = downloadInfo ? downloadInfo.href : audioInfo.href;
    const titulo = sanitizeTitle(params.get("t") || "", audioInfo.pathname);

    // Chave por pedido + pathname (evita colisão se um pedido tiver múltiplos MP3s individuais)
    // com fallback de leitura na chave antiga `${STORAGE_PREFIX}${idPedido}`
    const keyPerTrack = idPedido
      ? `${STORAGE_PREFIX}${idPedido}:${audioInfo.pathname}`
      : `${STORAGE_PREFIX}path:${audioInfo.pathname}`;
    const legacyKey = idPedido ? `${STORAGE_PREFIX}${idPedido}` : "";

    tracks = [
      {
        indice: 1,
        titulo,
        grupo: "",
        arquivo: `${titulo}.mp3`,
        tamanho_bytes: 0,
        streamHref: audioInfo.href,
        downloadHref: effectiveDownloadHref,
        pathname: audioInfo.pathname,
        storageKey: keyPerTrack,
        legacyKey,
      },
    ];
    isPlaylistMode = false;
    albumTitle = titulo;

    if (!storageAvailable) {
      setStatus("Modo privado: o navegador pode não manter o progresso ao sair", "warn");
    }
    selectTrack(0, false);
  }

  // Exposição controlada para testes automatizados em Node (sem efeito no navegador)
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { buildZipStoreBlob, crc32Bytes };
  }

  const playlistInfo = rawPlaylistUrl ? isAllowedAudioUrl(rawPlaylistUrl) : null;
  if (playlistInfo) {
    initPlaylistMode(playlistInfo);
    return;
  }

  const audioInfo = isAllowedAudioUrl(rawAudioUrl);
  if (!audioInfo) {
    showError(
      "Link de áudio inválido ou incompleto",
      "Abra esta página diretamente pelo botão do e-mail enviado pelo TocaTexto para ouvir o seu audiobook."
    );
    return;
  }

  initSingleMode(audioInfo);
})();
