/* ============================================================
   Bro-Radio — плеер
   ------------------------------------------------------------
   Ключевые принципы:
   • один <audio> в DOM (нужен для фонового воспроизведения на iOS);
   • НЕ ставим crossOrigin — он ломает часть icecast-потоков;
   • НЕ маршрутизируем звук через Web Audio API — на iOS это
     убивает воспроизведение при блокировке экрана;
   • состояние "хочет играть" (desiredPlaying) отдельно от
     фактического isPlaying — это основа автовосстановления.
   ============================================================ */

let currentStation = null;
let isPlaying = false;
let currentVolume = 0.8;
let audioElement = null;
let favorites = new Set();
let listeningHistory = [];
let currentTab = 'all';

// Намерение пользователя. Если true — при любом сбое/блокировке
// плеер будет пытаться продолжить эфир.
let desiredPlaying = false;

// Счётчики восстановления
let consecutiveErrors = 0;
let reconnectAttempts = 0;
let lastProgressAt = 0;
let reconnectTimer = null;
let historyLogged = false;
let switchingStation = false;

const MAX_CONSECUTIVE_ERRORS = 5;
const MAX_RECONNECT_ATTEMPTS = 6;
const STALL_TIMEOUT_MS = 20000;

// === ИНИЦИАЛИЗАЦИЯ ===
document.addEventListener('DOMContentLoaded', initApp);

function initApp() {
    setupAudio();
    loadFavorites();
    loadHistory();
    loadStations();
    setupEventListeners();
    setupSpectrum();
    setupThemes();
    setupKeyboardShortcuts();
    setupAnimationOptimization();
    setCurrentYear();
}

// === АУДИО ===
function setupAudio() {
    audioElement = document.getElementById('audio-player');
    if (!audioElement) {
        audioElement = document.createElement('audio');
        audioElement.id = 'audio-player';
        document.body.appendChild(audioElement);
    }

    audioElement.preload = 'none';
    audioElement.setAttribute('playsinline', '');
    audioElement.setAttribute('webkit-playsinline', '');
    // crossOrigin намеренно НЕ выставляем: большинство радио-серверов
    // не отдают CORS-заголовки, и браузер просто отказывается играть.
    audioElement.volume = currentVolume;

    audioElement.addEventListener('error', handleAudioError);
    audioElement.addEventListener('ended', handleAudioEnded);
    audioElement.addEventListener('playing', handlePlaying);
    audioElement.addEventListener('waiting', handleBuffering);
    audioElement.addEventListener('stalled', handleBuffering);
    audioElement.addEventListener('pause', handleUnexpectedPause);
    audioElement.addEventListener('timeupdate', handleProgress);
    audioElement.addEventListener('canplay', handleProgress);

    setupMediaSession();
    setupBackgroundPlayback();
    startWatchdog();
    initPlayer();
}

function handleProgress() {
    lastProgressAt = Date.now();
}

function handlePlaying() {
    isPlaying = true;
    lastProgressAt = Date.now();
    consecutiveErrors = 0;
    reconnectAttempts = 0;

    document.getElementById('play-btn')?.classList.add('playing');

    if (currentStation) {
        setStatus(`▶ ${currentStation.code}`);
        markPlayingStation(currentStation.code);
        if (!historyLogged) {
            addToHistory(currentStation);
            historyLogged = true;
        }
    }

    setMediaSessionState('playing');
    updateMediaSessionMetadata();
}

function handleBuffering() {
    if (!desiredPlaying || audioElement.paused) return;
    setStatus('⏳ Буферизация…');
}

function handleUnexpectedPause() {
    if (!desiredPlaying || switchingStation) return;
    // Некоторые мобильные браузеры ставят поток на паузу при блокировке
    // экрана. Если воспроизведение было запущено жестом — пробуем вернуть.
    if (document.hidden) {
        setTimeout(() => {
            if (desiredPlaying && audioElement.paused) safePlay();
        }, 300);
    }
}

function handleAudioError() {
    if (!currentStation) return;
    console.warn('Ошибка потока:', currentStation.code, audioElement.error);

    // Если мы уже в режиме переподключения — продолжаем попытки,
    // а не прыгаем сразу на другую станцию.
    if (reconnectAttempts > 0 && desiredPlaying) {
        scheduleReconnect('Ошибка потока');
        return;
    }
    handleStreamFailure(audioElement.error);
}

function handleAudioEnded() {
    // Для живого эфира "ended" почти всегда означает обрыв соединения.
    if (desiredPlaying) {
        scheduleReconnect('Поток завершился');
    } else {
        isPlaying = false;
        document.getElementById('play-btn')?.classList.remove('playing');
        setStatus('Воспроизведение завершено');
        setMediaSessionState('none');
    }
}

function handleStreamFailure(err) {
    // Станция просто выбрана, но пользователь не просил играть —
    // не начинаем автоперебор, просто сообщаем.
    if (!desiredPlaying) {
        setStatus('❌ Станция недоступна');
        return;
    }

    consecutiveErrors++;

    if (consecutiveErrors > MAX_CONSECUTIVE_ERRORS) {
        desiredPlaying = false;
        isPlaying = false;
        document.getElementById('play-btn')?.classList.remove('playing');
        setStatus('❌ Станции недоступны. Проверьте соединение.');
        return;
    }

    setStatus('❌ Не удалось загрузить. Пробую следующую…');

    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
        if (!desiredPlaying) return;
        nextStation();
    }, 1200 + consecutiveErrors * 600);
}

function scheduleReconnect(reason) {
    if (!desiredPlaying || !currentStation) return;

    reconnectAttempts++;

    if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
        desiredPlaying = false;
        isPlaying = false;
        document.getElementById('play-btn')?.classList.remove('playing');
        setStatus('❌ Поток недоступен');
        return;
    }

    const delay = Math.min(1000 * Math.pow(2, reconnectAttempts - 1), 15000);
    setStatus(`🔄 ${reason}. Переподключение через ${Math.round(delay / 1000)} с…`);

    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
        if (!desiredPlaying || !currentStation) return;
        try {
            audioElement.src = currentStation.url;
            audioElement.load();
        } catch (e) {
            console.warn('Не удалось перезагрузить поток:', e);
        }
        safePlay();
    }, delay);
}

function safePlay() {
    if (!audioElement) return;
    const p = audioElement.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
}

function startWatchdog() {
    setInterval(() => {
        if (!desiredPlaying || !currentStation) return;

        // Работает и в фоне (таймеры просто тротлятся). На iOS при
        // блокировке JS засыпает — там восстановлением занимается система.
        if (audioElement.paused) {
            scheduleReconnect('Поток остановлен');
            return;
        }
        if (lastProgressAt && Date.now() - lastProgressAt > STALL_TIMEOUT_MS) {
            scheduleReconnect('Нет данных');
        }
    }, 5000);
}

function initPlayer() {
    if (audioElement) audioElement.volume = currentVolume;
    const slider = document.getElementById('volume-slider');
    if (slider) slider.value = Math.round(currentVolume * 100);
    const value = document.getElementById('volume-value');
    if (value) value.textContent = Math.round(currentVolume * 100) + '%';
}

// === ФОНОВОЕ ВОСПРОИЗВЕДЕНИЕ ===
function setupBackgroundPlayback() {
    // ВАЖНО: при скрытии страницы мы НЕ ставим на паузу.
    // Просто страхуемся на случай, если браузер остановил поток сам.
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) return;
        if (desiredPlaying && audioElement.paused) {
            setTimeout(() => {
                if (desiredPlaying && audioElement.paused) safePlay();
            }, 200);
        }
    });

    // Возврат из блокировки / из bfcache
    window.addEventListener('pageshow', () => {
        if (desiredPlaying && audioElement.paused) safePlay();
    });

    window.addEventListener('focus', () => {
        if (desiredPlaying && audioElement.paused) safePlay();
    });
}

// === ВОСПРОИЗВЕДЕНИЕ ===
async function playAudio() {
    if (!currentStation) {
        setStatus('Сначала выберите станцию');
        return;
    }

    desiredPlaying = true;
    setStatus(`⏳ Подключение: ${currentStation.code}…`);

    try {
        await audioElement.play();
    } catch (err) {
        if (err && err.name === 'NotAllowedError') {
            desiredPlaying = false;
            setStatus('⚠️ Автозапуск заблокирован — нажмите ▶');
        } else {
            handleStreamFailure(err);
        }
    }
}

function pauseAudio() {
    desiredPlaying = false;
    clearTimeout(reconnectTimer);
    audioElement.pause();
    isPlaying = false;

    document.getElementById('play-btn')?.classList.remove('playing');
    document.querySelectorAll('.station-item.playing').forEach(item => item.classList.remove('playing'));

    setStatus('⏸ Пауза');
    setMediaSessionState('paused');
    // Метаданные НЕ обнуляем: иначе локскрин теряет название станции.
}

function stopAudio() {
    desiredPlaying = false;
    clearTimeout(reconnectTimer);
    audioElement.pause();
    try {
        audioElement.currentTime = 0;
    } catch (e) {
        // Для живых потоков currentTime может быть недоступен — это нормально.
    }
    isPlaying = false;

    document.getElementById('play-btn')?.classList.remove('playing');
    document.querySelectorAll('.station-item.playing').forEach(item => item.classList.remove('playing'));

    setStatus('⏹ Остановлено');
    setMediaSessionState('none');
}

// === ВЫБОР СТАНЦИИ ===
function selectStation(station, options = {}) {
    if (!station) return;

    const autoplay = options.autoplay === undefined ? desiredPlaying : options.autoplay;

    historyLogged = false;
    consecutiveErrors = 0;
    reconnectAttempts = 0;
    clearTimeout(reconnectTimer);

    currentStation = station;

    // Визуальное выделение
    document.querySelectorAll('.station-item').forEach(item => {
        item.classList.remove('active', 'playing');
    });
    const selectedItem = findStationItem(station.code);
    if (selectedItem) {
        selectedItem.classList.add('active');
        if (autoplay) selectedItem.classList.add('playing');
        selectedItem.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    // Обновление интерфейса
    const codeDisplay = document.getElementById('station-code-display');
    if (codeDisplay) codeDisplay.textContent = `STATION: ${station.code}`;

    const bitrateDisplay = document.getElementById('bitrate-display');
    if (bitrateDisplay) bitrateDisplay.textContent = `${station.bitrate} kbps`;

    const stationsToShow = getCurrentTabStations();
    const stationIndex = stationsToShow.findIndex(s => s.code === station.code);
    const countDisplay = document.getElementById('station-count');
    if (countDisplay) {
        countDisplay.textContent = stationIndex >= 0
            ? `${stationIndex + 1}/${stationsToShow.length}`
            : `${stationsToShow.length}/${stations.length}`;
    }

    // Перезагрузка аудио
    switchingStation = true;
    audioElement.pause();
    audioElement.src = station.url;
    audioElement.load();
    // Сбрасываем флаг после того, как событие pause успело отработать
    setTimeout(() => { switchingStation = false; }, 0);

    updateFavoriteButton();
    updateMediaSessionMetadata();

    if (autoplay) {
        setStatus(`Выбрана: ${station.code}`);
        playAudio();
    } else {
        setStatus(`Выбрана: ${station.code}`);
        setMediaSessionState('paused');
    }
}

function findStationItem(code) {
    return Array.from(document.querySelectorAll('.station-item'))
        .find(item => item.dataset.code === code) || null;
}

function markPlayingStation(code) {
    document.querySelectorAll('.station-item').forEach(item => {
        item.classList.toggle('playing', item.dataset.code === code);
    });
}

// === ИЗБРАННОЕ И ИСТОРИЯ ===
function loadFavorites() {
    try {
        const saved = localStorage.getItem('broRadioFavorites');
        if (saved) favorites = new Set(JSON.parse(saved));
    } catch (e) { console.warn('Не удалось загрузить избранное:', e); }
}

function saveFavorites() {
    try {
        localStorage.setItem('broRadioFavorites', JSON.stringify([...favorites]));
    } catch (e) { console.warn('Не удалось сохранить избранное:', e); }
}

function loadHistory() {
    try {
        const saved = localStorage.getItem('broRadioHistory');
        if (saved) listeningHistory = JSON.parse(saved);
    } catch (e) { console.warn('Не удалось загрузить историю:', e); }
}

function saveHistory() {
    try {
        if (listeningHistory.length > 50) listeningHistory = listeningHistory.slice(-50);
        localStorage.setItem('broRadioHistory', JSON.stringify(listeningHistory));
    } catch (e) { console.warn('Не удалось сохранить историю:', e); }
}

function addToHistory(station) {
    const historyItem = {
        code: station.code,
        url: station.url,
        bitrate: station.bitrate,
        timestamp: new Date().toISOString(),
        time: new Date().toLocaleTimeString()
    };
    listeningHistory = listeningHistory.filter(item => item.code !== station.code);
    listeningHistory.unshift(historyItem);
    saveHistory();
}

function toggleFavorite(stationCode) {
    if (favorites.has(stationCode)) {
        favorites.delete(stationCode);
        setStatus(`❌ Удалено из избранного: ${stationCode}`);
    } else {
        favorites.add(stationCode);
        setStatus(`✅ Добавлено в избранное: ${stationCode}`);
    }
    saveFavorites();
    updateFavoriteButton();
    loadStations();
    setTimeout(() => {
        if (currentStation && isPlaying) setStatus(`▶ ${currentStation.code}`);
    }, 3000);
}

function updateFavoriteButton() {
    const favoriteBtn = document.getElementById('favorite-btn');
    if (!favoriteBtn) return;
    if (currentStation && favorites.has(currentStation.code)) {
        favoriteBtn.classList.add('active');
        favoriteBtn.title = 'Удалить из избранного';
    } else {
        favoriteBtn.classList.remove('active');
        favoriteBtn.title = 'Добавить в избранное';
    }
}

// === СПИСОК СТАНЦИЙ ===
function loadStations() {
    const stationList = document.getElementById('station-list');
    const stationCount = document.getElementById('station-count');
    if (!stationList) return;

    const scrollTop = stationList.scrollTop;

    let stationsToShow = [];
    switch (currentTab) {
        case 'all': stationsToShow = stations; break;
        case 'favorites': stationsToShow = stations.filter(s => favorites.has(s.code)); break;
        case 'history':
            stationsToShow = stations.filter(s => listeningHistory.some(item => item.code === s.code));
            stationsToShow.sort((a, b) => {
                const aTime = listeningHistory.find(item => item.code === a.code)?.timestamp || '';
                const bTime = listeningHistory.find(item => item.code === b.code)?.timestamp || '';
                return bTime.localeCompare(aTime);
            });
            break;
    }

    stationList.innerHTML = '';

    if (stationsToShow.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'station-empty';
        empty.textContent = currentTab === 'favorites'
            ? 'В избранном пока пусто. Нажмите ♥ на станции.'
            : 'История пуста — включите любую станцию.';
        stationList.appendChild(empty);
    }

    stationsToShow.forEach(station => {
        const item = document.createElement('div');
        item.className = 'station-item';
        item.dataset.code = station.code;

        const codeEl = document.createElement('span');
        codeEl.className = 'station-code';
        codeEl.textContent = (favorites.has(station.code) ? '★ ' : '') + station.code;

        const bitrateEl = document.createElement('span');
        bitrateEl.className = 'station-bitrate';
        bitrateEl.textContent = `${station.bitrate}k`;

        item.append(codeEl, bitrateEl);
        item.addEventListener('click', () => selectStation(station, { autoplay: true }));
        stationList.appendChild(item);
    });

    if (stationCount) stationCount.textContent = `${stationsToShow.length}/${stations.length}`;

    // Восстанавливаем выделение и позицию скролла после перерисовки
    if (currentStation) {
        const selectedItem = findStationItem(currentStation.code);
        if (selectedItem) {
            selectedItem.classList.add('active');
            if (isPlaying) selectedItem.classList.add('playing');
        }
    }
    stationList.scrollTop = scrollTop;

    if (!currentStation && stationsToShow.length > 0) {
        // Станцию выбираем, но НЕ запускаем: автозвук без жеста запрещён,
        // да и "само заиграло" — плохой UX.
        selectStation(stationsToShow[0], { autoplay: false });
    }
}

function getCurrentTabStations() {
    switch (currentTab) {
        case 'all': return stations;
        case 'favorites': return stations.filter(s => favorites.has(s.code));
        case 'history': return stations.filter(s => listeningHistory.some(item => item.code === s.code));
        default: return stations;
    }
}

function nextStation() {
    const stationsToShow = getCurrentTabStations();
    if (stationsToShow.length === 0) {
        setStatus('В этой вкладке нет станций');
        return;
    }
    const currentIndex = currentStation
        ? stationsToShow.findIndex(s => s.code === currentStation.code)
        : -1;
    const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % stationsToShow.length;
    selectStation(stationsToShow[nextIndex], { autoplay: desiredPlaying });
}

function prevStation() {
    const stationsToShow = getCurrentTabStations();
    if (stationsToShow.length === 0) {
        setStatus('В этой вкладке нет станций');
        return;
    }
    const currentIndex = currentStation
        ? stationsToShow.findIndex(s => s.code === currentStation.code)
        : -1;
    const prevIndex = currentIndex === -1
        ? stationsToShow.length - 1
        : (currentIndex - 1 + stationsToShow.length) % stationsToShow.length;
    selectStation(stationsToShow[prevIndex], { autoplay: desiredPlaying });
}

// === MEDIA SESSION ===
function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;

    const setHandler = (action, handler) => {
        try { navigator.mediaSession.setActionHandler(action, handler); } catch (e) {}
    };

    setHandler('play', () => playAudio());
    setHandler('pause', () => pauseAudio());
    setHandler('stop', () => stopAudio());
    setHandler('previoustrack', () => prevStation());
    setHandler('nexttrack', () => nextStation());
}

function updateMediaSessionMetadata() {
    if (!('mediaSession' in navigator) || !currentStation) return;
    try {
        navigator.mediaSession.metadata = new MediaMetadata({
            title: currentStation.code,
            artist: 'Bro-Radio',
            album: 'Online Radio'
        });
    } catch (e) {}
}

function setMediaSessionState(state) {
    if (!('mediaSession' in navigator)) return;
    try { navigator.mediaSession.playbackState = state; } catch (e) {}
}

// === СПЕКТР (Winamp-style) ===
const SPECTRUM_BARS = 20;
const SPECTRUM_FRAME_MS = 1000 / 30;

const spectrumState = {
    bars: [],
    rafId: null,
    lastFrame: 0,
    beatAt: 0,
    kick: 0,
    snare: 0,
    initialized: false
};

function setupSpectrum() {
    const container = document.querySelector('.spectrum-bars');
    if (!container) return;

    if (!spectrumState.initialized) {
        container.innerHTML = '';
        spectrumState.bars = [];

        for (let i = 0; i < SPECTRUM_BARS; i++) {
            const bar = document.createElement('div');
            bar.className = 'spectrum-bar';

            const fill = document.createElement('div');
            fill.className = 'spectrum-fill';

            const peak = document.createElement('div');
            peak.className = 'spectrum-peak';

            bar.append(fill, peak);
            container.appendChild(bar);

            spectrumState.bars.push({
                fill,
                peakEl: peak,
                value: 0,
                peak: 0,
                holdUntil: 0,
                noise: Math.random(),
                phase: Math.random() * Math.PI * 2
            });
        }
        spectrumState.initialized = true;
    }

    const reduceMotion = window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reduceMotion) {
        // Людям с чувствительностью к анимации — статичная картинка
        spectrumState.bars.forEach((bar, i) => {
            const v = 0.15 + 0.35 * Math.abs(Math.sin(i * 0.7));
            bar.fill.style.clipPath = `inset(${((1 - v) * 100).toFixed(1)}% 0 0 0)`;
            bar.peakEl.style.opacity = '0';
        });
        return;
    }

    startSpectrumLoop();
}

function startSpectrumLoop() {
    stopSpectrumLoop();
    spectrumState.lastFrame = 0;

    const step = (now) => {
        spectrumState.rafId = requestAnimationFrame(step);

        if (!spectrumState.lastFrame) {
            spectrumState.lastFrame = now;
            return;
        }
        if (now - spectrumState.lastFrame < SPECTRUM_FRAME_MS) return;

        const dt = Math.min(now - spectrumState.lastFrame, 200);
        spectrumState.lastFrame = now;
        renderSpectrumFrame(now, dt);
    };

    spectrumState.rafId = requestAnimationFrame(step);
}

function stopSpectrumLoop() {
    if (spectrumState.rafId) cancelAnimationFrame(spectrumState.rafId);
    spectrumState.rafId = null;
}

// Приблизительный "спектр музыки": низы выше, в середине горб (голос/снейр),
// верха ниже. Именно поэтому полоски двигаются не одинаково.
function bassEnvelope(i, n) {
    const x = n > 1 ? i / (n - 1) : 0;
    const bass = Math.pow(1 - x, 1.5);
    const mid = 0.35 * Math.exp(-Math.pow((x - 0.42) / 0.2, 2));
    return Math.min(1, 0.1 + bass * 0.7 + mid);
}

function renderSpectrumFrame(now, dt) {
    const active = isPlaying && !audioElement.paused && !audioElement.ended;
    const n = spectrumState.bars.length;
    const time = now * 0.001;

    if (active) {
        // "Удары": в реальной музыке бас бьёт неравномерно
        if (now > spectrumState.beatAt) {
            spectrumState.kick = 1;
            spectrumState.beatAt = now + 110 + Math.random() * 260;
            if (Math.random() < 0.35) spectrumState.snare = 0.85;
        }
    } else {
        spectrumState.kick = 0;
        spectrumState.snare = 0;
    }

    spectrumState.kick *= Math.pow(0.86, dt / 16.7);
    spectrumState.snare *= Math.pow(0.80, dt / 16.7);

    for (let i = 0; i < n; i++) {
        const bar = spectrumState.bars[i];
        const env = bassEnvelope(i, n);

        if (active) {
            bar.phase += 0.05 + Math.random() * 0.05;
            bar.noise += (Math.random() - 0.5) * 0.35;
            bar.noise = Math.max(0, Math.min(1, bar.noise));

            const wobble = 0.5 + 0.5 * Math.sin(bar.phase + time * 1.7);
            let target = env * (0.18 + 0.48 * bar.noise + 0.3 * wobble);

            // Бас-бочка поднимает низкие полосы
            target += spectrumState.kick * env * 0.55;

            // Снейр — средние
            if (i >= 7 && i <= 13) {
                target += spectrumState.snare * 0.4 * (0.5 + bar.noise * 0.5);
            }

            // Редкие всплески "высоких частот"
            if (Math.random() < 0.02) target += 0.3;

            target = Math.max(0, Math.min(1, target));

            // Быстрая атака, медленный спад — как у настоящего индикатора
            const k = target > bar.value ? 0.55 : 0.14;
            bar.value += (target - bar.value) * k;
        } else {
            // Не синусоида: просто плавно падаем в ноль
            bar.value += (0 - bar.value) * 0.12;
            if (bar.value < 0.003) bar.value = 0;
        }

        // Пиковые "шапки": держатся ~450 мс и падают
        if (bar.value >= bar.peak) {
            bar.peak = bar.value;
            bar.holdUntil = now + 450;
        } else if (now > bar.holdUntil) {
            bar.peak = Math.max(bar.value, bar.peak - 0.018 * (dt / 16.7));
        }

        if (bar.value > 0.004) {
            const clip = `inset(${((1 - bar.value) * 100).toFixed(1)}% 0 0 0)`;
            bar.fill.style.clipPath = clip;
            bar.fill.style.webkitClipPath = clip;
        } else if (bar.fill.style.clipPath !== 'inset(100% 0 0 0)') {
            bar.fill.style.clipPath = 'inset(100% 0 0 0)';
            bar.fill.style.webkitClipPath = 'inset(100% 0 0 0)';
        }

        bar.peakEl.style.bottom = `${(bar.peak * 100).toFixed(1)}%`;
        bar.peakEl.style.opacity = bar.peak > 0.02 ? '0.85' : '0';
    }
}

function setupAnimationOptimization() {
    document.addEventListener('visibilitychange', () => {
        // Звук продолжает играть в фоне, анимацию останавливаем ради батареи
        if (document.hidden) {
            stopSpectrumLoop();
        } else {
            startSpectrumLoop();
        }
    });
}

// === ТЕМЫ ОФОРМЛЕНИЯ ===
const THEMES = [
    { id: 'classic', name: 'Классика', color: '#2bff62' },
    { id: 'pink', name: 'Розовый', color: '#ff4fa3' },
    { id: 'purple', name: 'Фиолетовый', color: '#a855ff' },
    { id: 'cyan', name: 'Голубой', color: '#22d3ee' },
    { id: 'amber', name: 'Янтарный', color: '#ffb020' },
    { id: 'crimson', name: 'Алый', color: '#ff3b4e' }
];

const THEME_STORAGE_KEY = 'broRadioTheme';
let currentTheme = 'classic';

function getSavedTheme() {
    try {
        const saved = localStorage.getItem(THEME_STORAGE_KEY);
        return THEMES.some(t => t.id === saved) ? saved : 'classic';
    } catch (e) {
        return 'classic';
    }
}

function applyTheme(id, persist) {
    currentTheme = THEMES.some(t => t.id === id) ? id : 'classic';
    document.documentElement.setAttribute('data-theme', currentTheme);

    if (persist) {
        try { localStorage.setItem(THEME_STORAGE_KEY, currentTheme); } catch (e) {}
    }

    updateThemeUI();
}

function updateThemeUI() {
    const theme = THEMES.find(t => t.id === currentTheme) || THEMES[0];

    const btn = document.getElementById('theme-btn');
    if (btn) {
        btn.title = `Тема: ${theme.name} (T)`;
        btn.setAttribute('aria-label', `Тема: ${theme.name}. Сменить тему`);
    }

    document.querySelectorAll('.theme-option').forEach(option => {
        const active = option.dataset.theme === currentTheme;
        option.classList.toggle('active', active);
        option.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    // Цвет адресной строки мобильного браузера
    const meta = document.getElementById('theme-color');
    if (meta) {
        const bg = getComputedStyle(document.documentElement)
            .getPropertyValue('--bg-dark').trim();
        meta.setAttribute('content', bg || '#0a0a0a');
    }
}

function buildThemeList() {
    const list = document.getElementById('theme-list');
    if (!list || list.childElementCount) return;

    THEMES.forEach(theme => {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'theme-option';
        option.dataset.theme = theme.id;
        option.title = theme.name;

        const dot = document.createElement('span');
        dot.className = 'theme-dot';
        dot.style.background = theme.color;
        dot.style.color = theme.color;

        const label = document.createElement('span');
        label.textContent = theme.name;

        option.append(dot, label);
        option.addEventListener('click', () => {
            applyTheme(theme.id, true);
            closeThemePanel();
        });

        list.appendChild(option);
    });
}

function openThemePanel() {
    const panel = document.getElementById('theme-panel');
    if (!panel) return;
    panel.hidden = false;
    document.getElementById('theme-btn')?.setAttribute('aria-expanded', 'true');
    updateThemeUI();
}

function closeThemePanel() {
    const panel = document.getElementById('theme-panel');
    if (!panel) return;
    panel.hidden = true;
    document.getElementById('theme-btn')?.setAttribute('aria-expanded', 'false');
}

function toggleThemePanel() {
    const panel = document.getElementById('theme-panel');
    if (!panel) return;
    if (panel.hidden) openThemePanel(); else closeThemePanel();
}

function cycleTheme() {
    const index = THEMES.findIndex(t => t.id === currentTheme);
    const next = THEMES[(index + 1) % THEMES.length];
    applyTheme(next.id, true);
}

function setupThemes() {
    buildThemeList();
    applyTheme(getSavedTheme(), false);

    document.getElementById('theme-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleThemePanel();
    });

    // Клик мимо панели закрывает её
    document.addEventListener('click', (e) => {
        const panel = document.getElementById('theme-panel');
        if (!panel || panel.hidden) return;
        if (panel.contains(e.target)) return;
        if (document.getElementById('theme-btn')?.contains(e.target)) return;
        closeThemePanel();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeThemePanel();
    });
}

// === ОБРАБОТЧИКИ СОБЫТИЙ ===
function setupEventListeners() {
    document.getElementById('play-btn')?.addEventListener('click', playAudio);
    document.getElementById('pause-btn')?.addEventListener('click', pauseAudio);
    document.getElementById('stop-btn')?.addEventListener('click', stopAudio);
    document.getElementById('prev-btn')?.addEventListener('click', prevStation);
    document.getElementById('next-btn')?.addEventListener('click', nextStation);

    document.getElementById('favorite-btn')?.addEventListener('click', () => {
        if (currentStation) toggleFavorite(currentStation.code);
    });

    document.getElementById('all-tab')?.addEventListener('click', () => switchTab('all'));
    document.getElementById('favorites-tab')?.addEventListener('click', () => switchTab('favorites'));
    document.getElementById('history-tab')?.addEventListener('click', () => switchTab('history'));

    // Громкость
    const volumeSlider = document.getElementById('volume-slider');
    const volumeValue = document.getElementById('volume-value');
    volumeSlider?.addEventListener('input', (e) => {
        currentVolume = e.target.value / 100;
        if (audioElement) audioElement.volume = currentVolume;
        if (volumeValue) volumeValue.textContent = Math.round(currentVolume * 100) + '%';
    });

    // Поиск
    const searchInput = document.getElementById('station-search');
    const searchResults = document.getElementById('search-results');
    searchInput?.addEventListener('input', (e) => {
        const query = e.target.value.toLowerCase();
        if (query.length === 0) { searchResults.style.display = 'none'; return; }

        const filtered = stations.filter(s => s.code.toLowerCase().includes(query));
        if (filtered.length > 0) {
            searchResults.innerHTML = filtered.map(s =>
                `<div class="search-result-item" data-code="${s.code}">
                    ${s.code} <span style="color:#666">(${s.bitrate}k)</span>${favorites.has(s.code) ? ' ★' : ''}
                </div>`
            ).join('');
            searchResults.style.display = 'block';
            searchResults.querySelectorAll('.search-result-item').forEach(item => {
                item.addEventListener('click', () => {
                    const station = stations.find(s => s.code === item.dataset.code);
                    if (station) {
                        selectStation(station, { autoplay: true });
                        searchInput.value = '';
                        searchResults.style.display = 'none';
                        searchInput.blur();
                    }
                });
            });
        } else {
            searchResults.innerHTML = '<div class="search-result-item">Станция не найдена</div>';
            searchResults.style.display = 'block';
        }
    });

    document.addEventListener('click', (e) => {
        if (!searchInput?.contains(e.target) && !searchResults?.contains(e.target)) {
            searchResults.style.display = 'none';
        }
    });

    // Кнопки окна
    document.querySelector('.winamp-btn.minimize')?.addEventListener('click', () => {
        setStatus('Минимизировано');
    });
    document.querySelector('.winamp-btn.maximize')?.addEventListener('click', () => {
        const player = document.getElementById('winamp-player');
        if (player?.style.width === '100%') {
            player.style.width = '500px';
            setStatus('Обычный размер');
        } else {
            player.style.width = '100%';
            setStatus('Развернут');
        }
    });
    document.querySelector('.winamp-btn.close')?.addEventListener('click', () => {
        if (confirm('Закрыть Bro-Radio Player?')) {
            stopAudio();
            setStatus('Player закрыт');
        }
    });
}

// === ВКЛАДКИ ===
function switchTab(tabName) {
    currentTab = tabName;
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
    document.getElementById(`${tabName}-tab`)?.classList.add('active');
    loadStations();
}

// === КЛАВИАТУРА ===
function setupKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
        const target = e.target;
        const isEditable = target && (
            target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'BUTTON' ||
            target.isContentEditable
        );

        if (target?.id === 'station-search') {
            if (e.key === 'Escape') {
                target.value = '';
                document.getElementById('search-results').style.display = 'none';
            }
            return;
        }

        if (isEditable) return;

        switch (e.code) {
            case 'Space': e.preventDefault(); if (desiredPlaying) pauseAudio(); else playAudio(); break;
            case 'ArrowLeft': e.preventDefault(); prevStation(); break;
            case 'ArrowRight': e.preventDefault(); nextStation(); break;
            case 'Equal': case 'NumpadAdd': e.preventDefault(); changeVolume(0.1); break;
            case 'Minus': case 'NumpadSubtract': e.preventDefault(); changeVolume(-0.1); break;
            case 'KeyM': e.preventDefault(); toggleMute(); break;
            case 'KeyT': e.preventDefault(); cycleTheme(); break;
            case 'KeyS': e.preventDefault(); document.getElementById('station-search')?.focus(); break;
            case 'KeyF': e.preventDefault(); if (currentStation) toggleFavorite(currentStation.code); break;
            case 'Digit1': e.preventDefault(); switchTab('all'); break;
            case 'Digit2': e.preventDefault(); switchTab('favorites'); break;
            case 'Digit3': e.preventDefault(); switchTab('history'); break;
        }
    });
}

function changeVolume(delta) {
    currentVolume = Math.max(0, Math.min(1, currentVolume + delta));
    if (audioElement) audioElement.volume = currentVolume;
    const slider = document.getElementById('volume-slider');
    if (slider) slider.value = Math.round(currentVolume * 100);
    const value = document.getElementById('volume-value');
    if (value) value.textContent = Math.round(currentVolume * 100) + '%';
}

function toggleMute() {
    if (!audioElement) return;
    audioElement.muted = !audioElement.muted;
    setStatus(audioElement.muted ? '🔇 Звук выключен' : '🔊 Звук включен');
    setTimeout(() => {
        if (currentStation && desiredPlaying) setStatus(`▶ ${currentStation.code}`);
    }, 2000);
}

// === МЕЛОЧИ ===
function setStatus(text) {
    const el = document.getElementById('status-text');
    if (el) el.textContent = text;
}

function setCurrentYear() {
    const yearElement = document.querySelector('.footer-year');
    if (yearElement) {
        yearElement.textContent = `${new Date().getFullYear()}`;
    }
}

// === ОЧИСТКА ПРИ ВЫХОДЕ ===
window.addEventListener('beforeunload', () => {
    stopSpectrumLoop();
    clearTimeout(reconnectTimer);
    if (audioElement) audioElement.pause();
});
