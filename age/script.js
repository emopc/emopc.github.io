// FM631 Lab 14 － 瀏覽器端。只有在使用者選擇傳送時才會連上 Adafruit IO。
'use strict';
(() => {
  const LIMIT = 10;   // 題目是「超過」，剛好 10 歲不響。更改時也要改 ESP32 檔案中的 AGE_LIMIT。
  const $ = id => document.getElementById(id);
  const live = $('live'), still = $('still');
  const ctx = still.getContext('2d', { willReadFrequently: true });
  const pause = ms => new Promise(done => setTimeout(done, ms));
  const samples = [...$('samples').children];
  let run = 0, busy = false, ready = false, result = null;
  let audio, sending = false, lastPost = -Infinity, pending;
  $('rule').textContent = '超過 ' + LIMIT + ' 歲警報';

  // 隨程式附上模型，避免直接開啟檔案時，瀏覽器擋下讀取模型的網路請求。
  async function loadModels() {
    if (!window.faceapi || !window.labNetworks) throw new Error('missing models');
    const tf = faceapi.tf;
    if (!await tf.setBackend('cpu')) throw new Error('no CPU');
    await tf.ready();
    for (const [name, bundle] of Object.entries(window.labNetworks)) {
      const raw = atob(bundle.data);
      const data = Uint8Array.from(raw, c => c.charCodeAt(0));
      faceapi.nets[name].loadFromWeightMap(tf.io.decodeWeights(data.buffer, bundle.spec));
    }
    delete window.labNetworks;
    ready = true;
    controls();
  }

  function controls() {
    $('start').disabled = !ready || sending;
    $('startLabel').textContent = !ready ? '模型未就緒' : busy ? '停止測量' : result !== null ? '再測一次' : '開啟鏡頭';
    $('photo').disabled = !ready || busy || sending;
    $('send').disabled = result === null || busy || sending;
    $('clear').hidden = busy || sending || still.hidden;
    for (const id of ['auto','username','key','forget']) $(id).disabled = busy || sending;
    $('modeText').textContent = $('auto').checked ? '自動傳送已開啟' : '本機模式';
    $('mode').classList.toggle('online', $('auto').checked);
  }

  function feedback(text, bad=false) {
    $('feedback').hidden = !text;
    $('feedback').textContent = text;
    $('feedback').classList.toggle('bad', bad);
  }

  function status(text, kind='') {
    $('decision').textContent = text;
    $('decision').className = kind;
  }

  function showSamples(values, isPhoto=false) {
    $('sampleTitle').textContent = isPhoto ? '單張照片測量' : '連續 3 次取中間值';
    $('counter').textContent = values.length + (isPhoto ? ' / 1' : ' / 3');
    const selected = values.length === 3 ? values.indexOf(middle(values)) : (isPhoto ? 0 : -1);
    samples.forEach((box,i) => {
      box.hidden = isPhoto && i > 0;
      box.textContent = values[i] === undefined ? '—' : values[i] + ' 歲';
      box.classList.toggle('chosen', selected === i && values.length > 0);
    });
  }

  function stopCamera() {
    if (live.srcObject) live.srcObject.getTracks().forEach(t => t.stop());
    live.srcObject = null;
    live.hidden = true;
    $('dot').classList.remove('on');
  }

  function reset() {
    run++;
    busy = false;
    stopCamera();
    result = null;
    $('age').textContent = '—';
    $('standby').hidden = false;
    still.hidden = true;
    still.width = 1;
    still.height = 1;
    still.classList.remove('mirror');
    $('cameraLabel').textContent = '鏡頭待機';
    $('hint').textContent = '按「開啟鏡頭」開始測量';
    showSamples([]);
    status('等待測量');
    feedback('');
    controls();
  }

  function prepareAudio() {
    if (!$('sound').checked) return;
    try {
      const Sound = window.AudioContext || window.webkitAudioContext;
      if (!audio) audio = new Sound();
      audio.resume().catch(() => {});
    } catch (_) { /* 沒有音效功能仍可看文字結果 */ }
  }

  function beep() {
    if (!audio || !$('sound').checked || audio.state !== 'running') return;
    const tone = audio.createOscillator(), volume = audio.createGain();
    const t = audio.currentTime;
    tone.frequency.value = 660;
    volume.gain.setValueAtTime(0, t);
    volume.gain.linearRampToValueAtTime(0.075, t+0.02);
    volume.gain.linearRampToValueAtTime(0, t+0.36);
    tone.connect(volume).connect(audio.destination);
    tone.start(t); tone.stop(t+0.37);
  }

  // 將鏡頭的一格或單張照片畫進記憶體的畫布。只將整數年齡交給傳送函式。
  function copyFrame(source, w, h) {
    const scale = Math.min(1, 960 / Math.max(w,h));
    still.width = Math.max(1, Math.round(w*scale));
    still.height = Math.max(1, Math.round(h*scale));
    ctx.drawImage(source, 0, 0, still.width, still.height);
  }

  async function estimate() {
    const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 });
    const faces = await faceapi.detectAllFaces(still, opts).withFaceLandmarks(true);
    if (faces.length !== 1) return { problem: faces.length ? '畫面中有多人，請只留一張臉' : '沒有偵測到臉，請靠近並面向光源' };
    const [crop] = await faceapi.extractFaces(still, [faces[0].alignedRect]);
    const {age} = await faceapi.nets.ageGenderNet.predictAgeAndGender(crop);
    if (!Number.isFinite(age) || age < 0 || age > 120) return { problem: '這次估測無效，請換個角度再試' };
    return { value: Math.round(age), box: faces[0].detection.box };
  }

  function middle(values) {
    // 三次由小到大排列，取第二個。例如 18、42、20 的中間值為 20。
    return [...values].sort((a,b) => a-b)[1];
  }

  function finish(values, box, isPhoto) {
    busy = false;
    result = isPhoto ? values[0] : middle(values);
    stopCamera();
    still.classList.toggle('mirror', !isPhoto);
    still.hidden = false;
    $('standby').hidden = true;
    const {x,y,width:w,height:h} = box;
    const len = Math.min(w,h)*0.18;
    ctx.strokeStyle='#85ffb3';
    ctx.lineWidth=Math.max(2,still.width/210);
    ctx.lineCap='round';
    for (const [px,py,dx,dy] of [[x,y,1,1],[x+w,y,-1,1],[x,y+h,1,-1],[x+w,y+h,-1,-1]]) {
      ctx.beginPath(); ctx.moveTo(px+len*dx,py); ctx.lineTo(px,py); ctx.lineTo(px,py+len*dy); ctx.stroke();
    }
    $('age').textContent = result;
    $('cameraLabel').textContent = isPhoto ? '照片測量完成' : '測量完成，鏡頭已關閉';
    $('hint').textContent = isPhoto ? '照片只測一次，結果僅供參考' : '已取三次估計值的中間值';
    showSamples(values, isPhoto);
    if (result > LIMIT) {
      status('觸發警報　超過 ' + LIMIT + ' 歲', 'alert');
      beep();
    } else {
      status('未觸發警報　' + LIMIT + ' 歲以下（含）', 'pass');
    }
    controls();
    if ($('auto').checked) sendResult();
  }

  function fail(id, message) {
    if (id !== run) return;
    reset();
    $('hint').textContent = message;
    status('本次沒有結果，請再試一次', 'alert');
  }

  function startRun() {
    reset();
    busy = true;
    controls();
    prepareAudio();
    return run;
  }

  async function camera() {
    if (busy) { reset(); return; }
    const id = startRun();
    status('請允許使用相機');
    $('hint').textContent = '正在開啟鏡頭…';
    if (!navigator.mediaDevices?.getUserMedia) {
      fail(id,'請用 Chrome 或 Edge 開啟解壓縮後的網頁，或改選照片');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video:{ facingMode:'user', width:{ideal:640}, height:{ideal:480} }, audio:false
      });
      if (id !== run) { stream.getTracks().forEach(t=>t.stop()); return; }
      live.srcObject = stream;
      live.hidden = false;
      await live.play();
      if (id !== run) return;
      $('standby').hidden = true;
      $('cameraLabel').textContent = '鏡頭開啟中';
      $('dot').classList.add('on');
      status('請正面看鏡頭');
      $('hint').textContent = '保持不動，等候三次估測完成';
      await pause(650);
      const values = [];
      const deadline = performance.now() + 30000;
      while (id === run && performance.now() < deadline) {
        if (!stream.active || !live.videoWidth) return fail(id,'鏡頭已中斷，可重新開啟或選擇照片');
        copyFrame(live,live.videoWidth,live.videoHeight);
        const r = await estimate();
        if (id !== run) return;
        if (r.problem) {
          values.length = 0;
          $('hint').textContent = r.problem;
          status('等待一張清楚的正臉');
        } else {
          values.push(r.value);
          if (values.length === 3) { finish(values, r.box, false); return; }
          $('hint').textContent = '保持不動，等候三次估測完成';
          status('測量中，已完成 ' + values.length + ' 次');
        }
        showSamples(values);
        await pause(460);
      }
      fail(id,'等候時間已到，請換個位置重試或選擇照片');
    } catch(error) {
      const messages = {
        NotAllowedError:'相機權限未開啟，請允許相機或改用照片',
        NotFoundError:'找不到鏡頭，請改按「選擇照片」',
        NotReadableError:'無法開啟鏡頭，請關閉其他視訊程式再試',
        SecurityError:'瀏覽器無法取用鏡頭，請改用照片'
      };
      fail(id, messages[error.name] || '無法完成鏡頭測量，請改用照片或重新開啟網頁');
    }
  }

  async function photo(file) {
    if (!file || busy || sending) return;
    const id = startRun();
    const address = URL.createObjectURL(file);
    try {
      status('正在分析照片');
      $('hint').textContent = '影像只在這台裝置處理';
      const img = new Image();
      img.src = address;
      await img.decode();
      if (id !== run) return;
      copyFrame(img, img.naturalWidth, img.naturalHeight);
      const r = await estimate();
      if (id !== run) return;
      if (r.problem) return fail(id, r.problem + '，請重選照片');
      finish([r.value],r.box,true);
    } catch (_) {
      fail(id, '請選一張清楚的 JPG、PNG 或 WebP 正面照');
    } finally { URL.revokeObjectURL(address); }
  }

  // 只發送一筆 age 資料。金鑰放在 HTTPS 標頭，不寫在網址或本機儲存空間。
  function connection() {
    const username = $('username').value.trim();
    const key = $('key').value.trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(username) || !key || /\s/.test(key)) {
      $('cloud').open = true;
      feedback('請填寫 Adafruit IO 的 Username 和 Active Key。帳號名稱請勿填信箱。', true);
      return null;
    }
    return {username,key};
  }

  async function sendResult() {
    if (result === null || sending || busy) return;
    const credentials = connection();
    if (!credentials) return;
    if (performance.now()-lastPost < 3000) {
      feedback('剛送出過一次，請稍等 3 秒再傳送。',true);
      return;
    }
    lastPost = performance.now();
    sending = true;
    controls();
    feedback('正在傳送到 Adafruit IO…');
    pending = new AbortController();
    const timer = setTimeout(() => pending.abort(),12000);
    try {
      const url = 'https://io.adafruit.com/api/v2/' + encodeURIComponent(credentials.username) + '/feeds/age/data';
      const reply = await fetch(url, {
        method:'POST', redirect:'error', credentials:'omit', referrerPolicy:'no-referrer',
        headers:{ 'X-AIO-Key':credentials.key, 'Content-Type':'application/json' },
        body:JSON.stringify({ value:result }), signal:pending.signal
      });
      if (reply.ok) {
        feedback('已傳送 ' + result + ' 歲到 age。請到 Thonny 確認 ESP32 是否收到。');
      } else {
        const tips = {401:'請檢查 Username 和 Active Key 是否屬於同一帳號。',403:'請確認帳號及金鑰權限。',404:'請確認已建立小寫的 age Feed。',429:'傳送太頻繁，請稍後再試。'};
        feedback('傳送失敗（' + reply.status + '）。' + (tips[reply.status] || '請檢查帳號、金鑰和 age Feed。'),true);
      }
    } catch (_) {
      feedback('無法確認傳送結果。請檢查網路與 age Feed，必要時改用 GitHub Pages 網址開啟。', true);
    } finally {
      clearTimeout(timer); pending=null; sending=false; controls();
    }
  }

  function forget() {
    $('username').value = ''; $('key').value = ''; $('auto').checked = false;
    feedback(''); controls();
  }
  $('start').onclick = camera;
  $('clear').onclick = reset;
  $('photo').onclick = () => $('file').click();
  $('file').onchange = () => {
    const file = $('file').files[0];
    $('file').value = '';
    photo(file);
  };
  $('send').onclick = sendResult;
  $('auto').onchange = () => {
    if ($('auto').checked && !connection()) $('auto').checked = false;
    else feedback($('auto').checked ? '接下來每次完成測量，會自動傳送一筆年齡。' : '');
    controls();
  };
  for (const id of ['username','key']) $(id).oninput = () => { $('auto').checked=false; feedback(''); controls(); };
  $('forget').onclick = forget;
  window.addEventListener('pagehide', () => { pending?.abort(); reset(); forget(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && busy) reset(); });
  forget();
  loadModels().catch(() => {
    controls();
    status('模型載入失敗', 'alert');
    $('hint').textContent = '請先將 ZIP 全部解壓縮，保留整個 age 資料夾，再打開 index.html';
  });
})();
