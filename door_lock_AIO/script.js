/* LAB15 AIO classroom demo: adapted from door_lock's face-api pipeline.
   Keep this order identical to ESP32 name_list. No credentials in source. */
'use strict';
const EXPECTED_NAMES = ['Chuan', 'cplo', 'Teddy'];
const FEED = 'door';
const THRESHOLD = 0.5;
const $ = (id) => document.getElementById(id);
const video = $('inputVideo');
const overlay = $('overlay');
let matcher = null, stream = null, config = null, modelsReady = false;
let busy = false, lastSent = 0;
function status(text, kind = '') {
  $('status').textContent = text;
  $('status').dataset.kind = kind;
}
function controls() {
  const active = !!stream && !!matcher;
  $('start').disabled = busy || active;
  $('stop').disabled = busy || !active;
  $('identify').disabled = busy || !active;
  for (const id of ['inputtext', 'aioUser', 'aioKey']) $(id).disabled = busy || active;
}
function readConfig() {
  const names = $('inputtext').value.split(',').map(s => s.trim());
  const user = $('aioUser').value.trim();
  const key = $('aioKey').value.trim();
  if (names.join(',') !== EXPECTED_NAMES.join(',')) {
    throw new Error('目前 ESP32 的名稱順序應為 ' + EXPECTED_NAMES.join(',') + '。');
  }
  if (!/^[A-Za-z0-9_-]+$/.test(user)) throw new Error('請輸入正確的 Adafruit IO 使用者名稱。');
  if (!key) throw new Error('請輸入自己的 Adafruit IO API Key。');
  return {names, user, key};
}
function apiUrl(cfg) {
  return `https://io.adafruit.com/api/v2/${encodeURIComponent(cfg.user)}/feeds/${FEED}`;
}
async function request(cfg, suffix = '', options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    let res;
    try {
      res = await fetch(apiUrl(cfg) + suffix, {
        ...options, headers: {'X-AIO-Key': cfg.key, ...(options.headers || {})},
        cache: 'no-store', credentials: 'omit', signal: controller.signal
      });
    } catch (err) {
      throw new Error(err.name === 'AbortError' ? 'Adafruit IO 連線逾時，請先確認 door 頻道，勿重複送出。' : '無法連線 Adafruit IO（網路或瀏覽器跨來源限制）。請確認網路及瀏覽器。');
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw new Error('Adafruit IO 帳號或金鑰錯誤（' + res.status + '）。');
      if (res.status === 404) throw new Error('找不到 door 頻道（404）。請確認帳號及 Feed Key。');
      if (res.status === 429) throw new Error('傳送太頻繁（429），請稍後再操作。');
      throw new Error('Adafruit IO 回傳錯誤：HTTP ' + res.status);
    }
    return res;
  } finally { clearTimeout(timer); }
}
async function sendResult(cfg, value) {
  await request(cfg, '/data', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({value: String(value)})
  });
}
async function getReference(label, n) {
  let img;
  for (const ext of ['jpg', 'png']) {
    try { img = await faceapi.fetchImage(`./images/${encodeURIComponent(label)}/${n}.${ext}`); break; }
    catch (_) { /* try the other extension */ }
  }
  if (!img) throw new Error(`找不到照片：images/${label}/${n}.jpg 或 .png`);
  const faces = await faceapi.detectAllFaces(img).withFaceLandmarks().withFaceDescriptors();
  if (faces.length !== 1) throw new Error(`照片 ${label}/${n} 必須能辨識出一張清楚的人臉，目前偵測到 ${faces.length} 張。`);
  return faces[0].descriptor;
}
async function loadMatcher(names) {
  if (!modelsReady) {
    await Promise.all([
      faceapi.nets.ssdMobilenetv1.loadFromUri('./models'),
      faceapi.nets.faceRecognitionNet.loadFromUri('./models'),
      faceapi.nets.faceLandmark68Net.loadFromUri('./models')
    ]);
    modelsReady = true;
  }
  const descriptors = [];
  for (const name of names) {
    const samples = [];
    for (let n = 1; n <= 3; n++) {
      status(`讀取熟人照片：${name} (${n}/3)`);
      samples.push(await getReference(name, n));
    }
    descriptors.push(new faceapi.LabeledFaceDescriptors(name, samples));
  }
  return new faceapi.FaceMatcher(descriptors, THRESHOLD);
}
function closeCamera() {
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; matcher = null; config = null;
  video.srcObject = null;
  overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
  $('cameraPanel').hidden = true;
  $('aioKey').value = '';
}
async function start() {
  if (busy || stream) return;
  busy = true; controls(); $('result').textContent = '';
  try {
    config = readConfig();
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('請使用 HTTPS 網頁與支援攝影機的 Chrome 或 Edge。');
    if (typeof faceapi === 'undefined') throw new Error('找不到 face-api.min.js，請確認 GitHub 檔案位置。');
    status('檢查 Adafruit IO 帳號及 door 頻道…');
    await request(config);
    status('讀取人臉辨識模型…');
    matcher = await loadMatcher(config.names);
    status('請允許使用攝影機…');
    stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: 'user'}, audio: false});
    video.srcObject = stream;
    $('cameraPanel').hidden = false;
    await video.play();
    status('模型與 Adafruit IO 已準備好，請按「辨識按鈕」。', 'ok');
  } catch (err) {
    closeCamera();
    status('啟動失敗：' + (err.message || '未知錯誤'), 'error');
  } finally { busy = false; controls(); }
}
function encodeKnown(index, distance) {
  if (!Number.isInteger(index) || index < 0 || index >= EXPECTED_NAMES.length || !Number.isFinite(distance) || distance < 0 || distance >= THRESHOLD) return null;
  // ESP32 decodes with ceil(value)-1 and value-index; avoid integer boundary at zero.
  return (index + Math.max(0.00001, Math.min(0.49999, distance))).toFixed(5);
}
async function identify() {
  if (busy || !matcher || !stream) return;
  if (Date.now() - lastSent < 11000) { status('上次已送出，請等課堂模型完成動作再辨識。'); return; }
  busy = true; controls(); $('result').textContent = '';
  try {
    status('辨識中…');
    const size = {width: video.videoWidth, height: video.videoHeight};
    if (!size.width || !size.height) throw new Error('攝影機尚未準備完成。');
    faceapi.matchDimensions(overlay, size);
    const faces = await faceapi.detectAllFaces(video).withFaceLandmarks().withFaceDescriptors();
    overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
    if (faces.length !== 1) {
      status(faces.length ? '請只讓一位測試者進入畫面；未傳送資料。' : '未偵測到人臉；未傳送資料。'); return;
    }
    const best = matcher.findBestMatch(faces[0].descriptor);
    const index = config.names.indexOf(best.label);
    const value = encodeKnown(index, best.distance);
    const box = faceapi.resizeResults(faces, size)[0].detection.box;
    if (value === null) {
      new faceapi.draw.DrawBox(box, {label: 'Unknown'}).draw(overlay);
      $('result').textContent = '我不認識你！未傳送開啟資料。';
      status('未知人臉，不觸發模型。'); return;
    }
    new faceapi.draw.DrawBox(box, {label: best.label + ' (' + best.distance.toFixed(3) + ')'}).draw(overlay);
    $('result').textContent = `辨識結果：${best.label}｜距離：${best.distance.toFixed(3)}`;
    // Do not retry automatically: a write may have arrived even if the response was lost.
    lastSent = Date.now();
    await sendResult(config, value);
    status(`已傳送至 door：${value}\n請確認 Thonny 與伺服馬達是否有反應。`, 'ok');
  } catch (err) { status('辨識／傳送失敗：' + (err.message || '未知錯誤') + '\n請先檢查 door 頻道及 Thonny 是否已收到資料。', 'error'); }
  finally { busy = false; controls(); }
}
$('start').addEventListener('click', start);
$('identify').addEventListener('click', identify);
$('stop').addEventListener('click', () => { closeCamera(); $('result').textContent = ''; status('已停止。再次使用請重新輸入金鑰。'); controls(); });
window.addEventListener('pagehide', closeCamera);
controls();
