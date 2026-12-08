/* Khair Mart — face capture for attendance (v17), shared by the owner app and Khair Kasir.
   Runs on the shop device: camera → face-api (vendor/face-api, loaded only when needed) → a 128-number descriptor
   and a small 96×96 JPEG of the face for the owner. The photo stays on the device except that small thumbnail at enrolment;
   the server only compares the numbers. Tests replace the engine with window.KFACE_STUB = { descriptor: [...] | null }. */
(function (root) {
  var base = '';
  var state = { loading: null, warm: null };
  function scriptBase() {
    var s = document.querySelector('script[src*="shared/face.js"]');
    return s ? s.src.replace(/shared\/face\.js.*$/, '') : '';
  }
  function loadScript(src) {
    return new Promise(function (ok, bad) {
      var s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = ok; s.onerror = function () { bad(new Error('load ' + src)); };
      document.head.appendChild(s);
    });
  }
  /** Loads the library and the three models once (≈7 MB the first time, then from the browser cache). */
  function load() {
    if (root.KFACE_STUB) return Promise.resolve(true);
    if (state.loading) return state.loading;
    base = base || scriptBase();
    state.loading = (root.faceapi ? Promise.resolve() : loadScript(base + 'vendor/face-api/face-api.js')).then(function () {
      // WebGL on phones and tablets; plain CPU when the device has none (slower but works). WASM is not shipped.
      var tf = root.faceapi.tf;
      return tf.setBackend('webgl').then(function (ok) { return ok ? ok : tf.setBackend('cpu'); }, function () { return tf.setBackend('cpu'); }).then(function () { return tf.ready(); });
    }).then(function () {
      var fa = root.faceapi, url = base + 'vendor/face-api/model';
      return Promise.all([fa.nets.tinyFaceDetector.loadFromUri(url), fa.nets.faceLandmark68TinyNet.loadFromUri(url), fa.nets.faceRecognitionNet.loadFromUri(url)]);
    }).then(function () { return true; }).catch(function (e) { state.loading = null; throw e; });
    return state.loading;
  }
  /** v59 (owner 2026-10-17: «لا يمكن استعمال الكميرا في تسجيل الحضور»): the front camera; any camera when that one cannot be had;
   *  one more try after a moment when the camera is busy (another app, the barcode scanner or the tamper shot letting it go).
   *  Rejects with the browser's error: camReason(e) says why. */
  function startCamera(video) {
    var md = navigator.mediaDevices;
    if (!md || !md.getUserMedia) { var e = new Error('NO_CAMERA'); e.name = 'NotSupportedError'; return Promise.reject(e); }
    var front = { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false };
    function get(c, again) {
      return md.getUserMedia(c).catch(function (e) {
        var n = e && e.name;
        if (c === front && (n === 'OverconstrainedError' || n === 'ConstraintNotSatisfiedError' || n === 'NotFoundError')) return get({ video: true, audio: false }, again);
        if (again && camReason(e) === 'busy') return new Promise(function (ok) { setTimeout(ok, 800); }).then(function () { return get(c, false); });
        throw e;
      });
    }
    return get(front, true).then(function (st) {
      video.srcObject = st; video.setAttribute('playsinline', ''); video.muted = true;
      return video.play().then(function () { return st; }, function () { return st; });
    });
  }
  /** Why the camera did not open: 'denied' (refused for this site, or for the browser itself), 'busy' (another app holds it),
   *  'none' (no camera), 'unsupported' (no camera in this browser / not https), 'other'. */
  function camReason(e) {
    var n = e && e.name;
    if (n === 'NotAllowedError' || n === 'PermissionDeniedError' || n === 'SecurityError') return 'denied';
    if (n === 'NotReadableError' || n === 'TrackStartError' || n === 'AbortError') return 'busy';
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError' || n === 'OverconstrainedError') return 'none';
    if (n === 'NotSupportedError') return 'unsupported';
    return 'other';
  }
  function stopCamera(stream) { try { (stream && stream.getTracks ? stream.getTracks() : []).forEach(function (t) { t.stop(); }); } catch (e) { } }
  function thumb(video, box) {
    var c = document.createElement('canvas'); c.width = 96; c.height = 96;
    var g = c.getContext('2d'), vw = video.videoWidth || 640, vh = video.videoHeight || 480;
    var b = box || { x: vw * 0.25, y: vh * 0.15, width: vw * 0.5, height: vh * 0.7 };
    var side = Math.max(b.width, b.height) * 1.3, cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    try { g.drawImage(video, Math.max(0, cx - side / 2), Math.max(0, cy - side / 2), side, side, 0, 0, 96, 96); } catch (e) { }
    return c.toDataURL('image/jpeg', 0.7);
  }
  /** v81 (staff 2026-12-08: «Camera for absensi … takes too long to recognize faces»): the three networks are run once on a blank
   *  picture right after loading, so the phone prepares its graphics programs (≈1–3 s the first time) while the worker is still
   *  finding his name, not after he has tapped it. Never fails: a refused warm-up only means the first reading does the work. */
  function warm() {
    if (root.KFACE_STUB) return Promise.resolve(true);
    if (state.warm) return state.warm;
    state.warm = load().then(function () {
      var fa = root.faceapi, c = document.createElement('canvas'); c.width = 160; c.height = 160;
      var g = c.getContext('2d'); g.fillStyle = '#888'; g.fillRect(0, 0, 160, 160);
      return fa.detectAllFaces(c, new fa.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 }))
        .then(function () { return fa.nets.faceLandmark68TinyNet.detectLandmarks(c); })
        .then(function () { return fa.nets.faceRecognitionNet.computeFaceDescriptor(c); });
    }).then(function () { return true; }, function () { state.warm = null; return false; });
    return state.warm;
  }
  /** One reading of the face in front of the camera: { descriptor: number[128], thumb, score } or null (no single clear face).
   *  v81: the check-in reads at 224 (about twice as fast as 320 for a face this close: it must fill ≥ 18 % of the picture anyway);
   *  the enrolment keeps 320 (opts.size). */
  function read(video, opts) {
    if (root.KFACE_STUB) {
      var d = typeof root.KFACE_STUB.descriptor === 'function' ? root.KFACE_STUB.descriptor() : root.KFACE_STUB.descriptor;
      return Promise.resolve(d ? { descriptor: d.slice(), thumb: 'data:image/jpeg;base64,' + 'A'.repeat(200), score: 0.99 } : null);
    }
    var fa = root.faceapi;
    return fa.detectAllFaces(video, new fa.TinyFaceDetectorOptions({ inputSize: (opts && opts.size) || 224, scoreThreshold: 0.5 })).withFaceLandmarks(true).withFaceDescriptors().then(function (all) {
      if (!all || all.length !== 1) return all && all.length > 1 ? { many: true } : null;
      var r = all[0], box = r.detection.box;
      if (box.width < (video.videoWidth || 640) * 0.18) return { small: true };
      return { descriptor: Array.prototype.slice.call(r.descriptor), thumb: thumb(video, box), score: r.detection.score };
    });
  }
  /** Average of n good readings (enrolment): steadier than a single photo. */
  function readAverage(video, n, onStep) {
    var got = [], tries = 0, best = null;
    function step() {
      if (got.length >= n) {
        var avg = new Array(128).fill(0);
        got.forEach(function (d) { for (var i = 0; i < 128; i++) avg[i] += d[i] / got.length; });
        return Promise.resolve({ descriptor: avg, thumb: best.thumb });
      }
      if (++tries > n * 6) return Promise.resolve(null);
      return read(video, { size: 320 }).then(function (r) {
        if (r && r.descriptor) { got.push(r.descriptor); if (!best || r.score > best.score) best = r; }
        if (onStep) onStep(got.length, n, r);
        return new Promise(function (ok) { setTimeout(ok, root.KFACE_STUB ? 0 : 150); }).then(step);
      });
    }
    return step();
  }
  root.KFace = { load: load, warm: warm, startCamera: startCamera, camReason: camReason, stopCamera: stopCamera, read: read, readAverage: readAverage };
})(window);
