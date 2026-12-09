/**
 * Modulo Scanner QR live basato su html5-qrcode (vendored localmente per uso offline).
 */
import { extractProductCode, parseTeamPairingPayload } from './store.js';

/**
 * Evita letture duplicate consecutive dello stesso QR mentre il telefono resta fermo sul cartellino.
 */
export function createScanDebouncer({ cooldownMs = 1600, nowFn = () => Date.now() } = {}) {
  let lastCode = '';
  let lastTime = 0;

  return {
    accept(rawText) {
      const code = extractProductCode(rawText);
      if (!code) return null;
      const now = nowFn();
      if (code === lastCode && now - lastTime < cooldownMs) {
        return null;
      }
      lastCode = code;
      lastTime = now;
      return code;
    },
    reset() {
      lastCode = '';
      lastTime = 0;
    }
  };
}

let scannerLibraryPromise = null;

async function loadScannerLibrary() {
  if (typeof window.Html5Qrcode === 'function') return;
  if (!scannerLibraryPromise) {
    scannerLibraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = './vendor/html5-qrcode.min.js';
      script.async = true;
      script.onload = () => typeof window.Html5Qrcode === 'function'
        ? resolve()
        : reject(new Error('Lettore QR non disponibile'));
      script.onerror = () => reject(new Error('Impossibile caricare il lettore QR'));
      document.head.appendChild(script);
    }).catch((err) => {
      scannerLibraryPromise = null;
      throw err;
    });
  }
  return scannerLibraryPromise;
}

export async function mountScanner() {
  if (typeof document === 'undefined') return null;

  const {
    registerScannerController,
    onQrCodeDetected,
    onTeamPairingDetected
  } = await import('./app.js');

  const btnToggle = document.getElementById('btn-toggle-scanner');
  const btnLabel = document.getElementById('scanner-btn-label') || btnToggle;
  const btnTorch = document.getElementById('btn-torch');
  const scannerBox = document.getElementById('scanner-box');
  const scannerPlaceholder = document.getElementById('scanner-placeholder');
  const scannerControls = document.getElementById('scanner-controls');
  const statusText = document.getElementById('scanner-status-text');

  let html5Qr = null;
  let isRunning = false;
  let isStarting = false;
  let torchOn = false;
  let lastPairTime = 0;
  const debouncer = createScanDebouncer({ cooldownMs: 1600 });

  function updateUi(running, message) {
    isRunning = running;
    scannerBox.classList.toggle('is-collapsed', !running);
    scannerPlaceholder.classList.toggle('hidden', running);
    scannerControls.classList.toggle('hidden', !running);
    btnLabel.textContent = running
      ? 'Ferma scansione QR'
      : 'Scansiona QR e aggiungi +1';
    if (message) statusText.textContent = message;
    if (!running) {
      torchOn = false;
      btnTorch.classList.add('hidden');
      btnTorch.textContent = 'Torcia';
    }
  }

  async function checkTorchSupport() {
    try {
      if (!html5Qr || typeof html5Qr.getRunningTrackCameraCapabilities !== 'function') return;
      const caps = html5Qr.getRunningTrackCameraCapabilities();
      if (caps && caps.torchFeature && caps.torchFeature().isSupported()) {
        btnTorch.classList.remove('hidden');
      }
    } catch (_) {
      // Torcia non supportata su questo dispositivo/browser
    }
  }

  async function toggleTorch() {
    if (!html5Qr || !isRunning) return;
    try {
      const caps = html5Qr.getRunningTrackCameraCapabilities();
      const torch = caps && caps.torchFeature && caps.torchFeature();
      if (!torch || !torch.isSupported()) return;
      torchOn = !torchOn;
      await torch.apply(torchOn);
      btnTorch.textContent = torchOn ? 'Spegni torcia' : 'Torcia';
    } catch (_) {
      btnTorch.classList.add('hidden');
    }
  }

  async function start() {
    if (isRunning || isStarting) return;
    isStarting = true;
    btnToggle.disabled = true;
    statusText.textContent = 'Caricamento lettore QR…';

    try {
      // La libreria pesante si carica solo quando serve lo scanner,
      // non durante il caricamento iniziale della Cassa.
      await loadScannerLibrary();
      updateUi(true, 'Avvio fotocamera posteriore...');
      debouncer.reset();
      if (!html5Qr) {
        html5Qr = new window.Html5Qrcode('qr-reader', { verbose: false });
      }

      const config = {
        fps: 10,
        qrbox: { width: 220, height: 220 },
        aspectRatio: 1.333
      };

      await html5Qr.start(
        { facingMode: 'environment' },
        config,
        (decodedText) => {
          const pairing = parseTeamPairingPayload(decodedText);
          if (pairing) {
            const now = Date.now();
            if (now - lastPairTime >= 3000) {
              lastPairTime = now;
              statusText.textContent = 'QR configurazione collega rilevato!';
              if (typeof onTeamPairingDetected === 'function') {
                onTeamPairingDetected(pairing);
              }
            }
            return;
          }

          const accepted = debouncer.accept(decodedText);
          if (accepted) {
            statusText.textContent = `Letto: ${accepted}`;
            onQrCodeDetected(accepted);
          }
        },
        () => {
          // Frame senza QR: ignora silenziosamente
        }
      );

      updateUi(true, 'Camera attiva — inquadra un QR (es. 3D-001)');
      await checkTorchSupport();
    } catch (err) {
      updateUi(
        false,
        `Fotocamera non disponibile (${err && err.message ? err.message : 'permesso negato'}). Usa la ricerca manuale.`
      );
    } finally {
      isStarting = false;
      btnToggle.disabled = false;
    }
  }

  async function stop() {
    if (!isRunning || !html5Qr) {
      updateUi(false, 'Inquadra il codice sul cartellino (es. 3D-001)');
      return;
    }
    try {
      await html5Qr.stop();
    } catch (_) {
      // Ignora errori se lo stream era già chiuso
    } finally {
      updateUi(false, 'Camera spenta — premi "Avvia camera" per riprendere');
    }
  }

  async function toggle() {
    if (isStarting) return;
    if (isRunning) await stop();
    else await start();
  }

  btnTorch.addEventListener('click', toggleTorch);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && isRunning) {
      stop().catch(() => {});
    }
  });

  const controller = { start, stop, toggle, isRunning: () => isRunning };
  registerScannerController(controller);
  return controller;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => mountScanner());
  } else {
    mountScanner();
  }
}
