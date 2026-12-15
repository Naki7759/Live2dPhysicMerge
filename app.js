(() => {
  const AIR = 5.0, MAX_UNDO = 20;

  // --- Core domain logic (exported for automated tests) ---
  const isPhysics = (d) => !!(d && typeof d === 'object' && d.Meta && Array.isArray(d.PhysicsSettings));
  const isCdi = (d) => !!(d && typeof d === 'object' && Array.isArray(d.Parameters));
  const findSetting = (d, id) => d.PhysicsSettings.find(s => s.Id === id);

  function normalizePhysics(d) {
    if (!Array.isArray(d.Meta.PhysicsDictionary)) d.Meta.PhysicsDictionary = [];
    const seen = new Set(d.Meta.PhysicsDictionary.map(x => x.Id));
    for (const s of d.PhysicsSettings) {
      s.Input ||= []; s.Output ||= []; s.Vertices ||= [];
      if (s.Id && !seen.has(s.Id)) { d.Meta.PhysicsDictionary.push({ Id: s.Id, Name: s.Id }); seen.add(s.Id); }
    }
    return recalcMeta(d);
  }
  function entriesOf(d) {
    const byId = new Map((d?.PhysicsSettings || []).map(s => [s.Id, s]));
    return (d?.Meta?.PhysicsDictionary || []).map(dict => ({ dict, setting: byId.get(dict.Id) })).filter(e => e.setting);
  }
  function statsOf(input) {
    const list = Array.isArray(input) ? input.map(t => t.data) : input ? [input] : [];
    const st = { groups: 0, inputs: 0, outputs: 0, pendulums: 0, vertices: 0 };
    for (const d of list) for (const { setting: s } of entriesOf(d)) {
      st.groups++; st.inputs += s.Input.length; st.outputs += s.Output.length;
      st.vertices += s.Vertices.length; st.pendulums += Math.max(0, s.Vertices.length - 1);
    }
    return st;
  }
  function recalcMeta(d) {
    const st = statsOf(d);
    Object.assign(d.Meta, { PhysicsSettingCount: st.groups, TotalInputCount: st.inputs, TotalOutputCount: st.outputs, VertexCount: st.vertices });
    return d;
  }
  function nextId(d) {
    const used = new Set(); let maxN = 0;
    for (const x of [...d.PhysicsSettings, ...(d.Meta.PhysicsDictionary || [])]) {
      if (!x?.Id) continue;
      used.add(x.Id);
      const m = String(x.Id).match(/(\d+)$/);
      if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
    }
    let n = maxN + 1;
    while (used.has(`PhysicsSetting${n}`)) n++;
    return `PhysicsSetting${n}`;
  }
  function missingRefs(setting, cdi) {
    if (!cdi || !setting) return [];
    const miss = new Set();
    const check = (ref) => {
      if (!ref?.Id) return;
      if (ref.Target === 'Parameter' && !cdi.params.has(ref.Id)) miss.add(ref.Id);
      else if (ref.Target === 'Part' && cdi.parts && !cdi.parts.has(ref.Id)) miss.add(`[Part] ${ref.Id}`);
    };
    (setting.Input || []).forEach(x => check(x.Source));
    (setting.Output || []).forEach(x => check(x.Destination));
    return [...miss];
  }
  function transferGroups(sourceData, selectedIds, targetFiles, cdi) {
    const picked = entriesOf(sourceData).filter(e => selectedIds.has(e.dict.Id));
    const duplicates = [], missMap = new Map();
    let applied = 0;
    for (const tf of targetFiles) {
      let changed = false;
      for (const { dict, setting } of picked) {
        const newName = `(移植用)${dict.Name}`;
        if (tf.data.Meta.PhysicsDictionary.some(x => x.Name === newName)) { duplicates.push(`${tf.name} → ${newName}`); continue; }
        const id = nextId(tf.data), copy = { ...structuredClone(setting), Id: id };
        tf.data.Meta.PhysicsDictionary.push({ ...structuredClone(dict), Id: id, Name: newName });
        tf.data.PhysicsSettings.push(copy);
        applied++; changed = true;
        const m = missingRefs(copy, cdi);
        if (m.length && !missMap.has(newName)) missMap.set(newName, m);
      }
      if (changed) recalcMeta(tf.data);
    }
    return { applied, duplicates, missing: [...missMap.entries()].map(([k, v]) => `${k}: ${v.join(' / ')}`) };
  }
  function renameGroup(data, id, rawName) {
    const name = String(rawName || '').trim();
    if (!name) return { ok: false, error: 'グループ名を入力してください。' };
    if (data.Meta.PhysicsDictionary.some(x => x.Id !== id && x.Name === name)) return { ok: false, error: '同じ名前のグループが既に存在します。' };
    const d = data.Meta.PhysicsDictionary.find(x => x.Id === id);
    return d ? (d.Name = name, { ok: true }) : { ok: false, error: 'グループが見つかりません。' };
  }
  const LIMITS = { Radius: [0.1, 1000], Mobility: [0, 1], Delay: [0.01, 10], Acceleration: [0.01, 20] };
  function recalcPositions(s) {
    if (!s.Vertices.length) return;
    s.Vertices[0].Position = { X: 0, Y: 0 };
    for (let i = 1; i < s.Vertices.length; i++) {
      s.Vertices[i].Position = { X: s.Vertices[i - 1].Position.X, Y: +(s.Vertices[i - 1].Position.Y + (s.Vertices[i].Radius || 0)).toFixed(4) };
    }
  }
  function addPendulum(data, id, copyIdx) {
    const s = findSetting(data, id); if (!s) return null;
    if (!s.Vertices.length) s.Vertices.push({ Position: { X: 0, Y: 0 }, Mobility: 1, Delay: 1, Acceleration: 1, Radius: 0 });
    const src = (copyIdx >= 1 && copyIdx < s.Vertices.length) ? s.Vertices[copyIdx] : null;
    s.Vertices.push({
      Position: { X: 0, Y: 0 },
      Mobility: src ? src.Mobility : 0.95,
      Delay: src ? src.Delay : 0.9,
      Acceleration: src ? src.Acceleration : 1.5,
      Radius: src ? (src.Radius || 10) : 10
    });
    recalcPositions(s); recalcMeta(data); return s.Vertices.length;
  }
  function removePendulum(data, id, idx) {
    const s = findSetting(data, id); if (!s || s.Vertices.length <= 2) return { ok: false, clamped: 0 };
    const rm = (idx >= 1 && idx < s.Vertices.length) ? idx : s.Vertices.length - 1;
    s.Vertices.splice(rm, 1);
    let clamped = 0;
    for (const o of s.Output || []) {
      if (o.VertexIndex > rm) { o.VertexIndex--; clamped++; }
      else if (o.VertexIndex >= s.Vertices.length) { o.VertexIndex = s.Vertices.length - 1; clamped++; }
    }
    recalcPositions(s); recalcMeta(data); return { ok: true, clamped };
  }
  function movePendulum(data, id, idx, dir) {
    const s = findSetting(data, id), dst = idx + dir;
    if (!s || idx < 1 || dst < 1 || dst >= s.Vertices.length) return false;
    [s.Vertices[idx], s.Vertices[dst]] = [s.Vertices[dst], s.Vertices[idx]];
    for (const o of s.Output || []) {
      if (o.VertexIndex === idx) o.VertexIndex = dst;
      else if (o.VertexIndex === dst) o.VertexIndex = idx;
    }
    recalcPositions(s); return true;
  }
  function editPendulum(data, id, idx, field, rawVal) {
    const s = findSetting(data, id), lim = LIMITS[field], v = parseFloat(rawVal);
    if (!s || !lim || idx < 1 || idx >= s.Vertices.length || !Number.isFinite(v)) return null;
    const val = Math.min(lim[1], Math.max(lim[0], v));
    s.Vertices[idx][field] = val;
    if (field === 'Radius') recalcPositions(s);
    return val;
  }
  function deleteGroup(data, id) {
    data.Meta.PhysicsDictionary = data.Meta.PhysicsDictionary.filter(x => x.Id !== id);
    data.PhysicsSettings = data.PhysicsSettings.filter(x => x.Id !== id);
    recalcMeta(data);
  }
  function addInput(data, id, paramId = 'ParamAngleX') {
    const s = findSetting(data, id); if (!s) return -1;
    s.Input.push({ Source: { Target: 'Parameter', Id: paramId }, Weight: 100, Type: 'Angle', Reflect: false });
    recalcMeta(data); return s.Input.length - 1;
  }
  function removeInput(data, id, idx) {
    const s = findSetting(data, id); if (!s || idx < 0 || idx >= s.Input.length) return false;
    s.Input.splice(idx, 1); recalcMeta(data); return true;
  }
  function addOutput(data, id, paramId = 'Param') {
    const s = findSetting(data, id); if (!s) return -1;
    s.Output.push({ Destination: { Target: 'Parameter', Id: paramId }, VertexIndex: Math.max(1, s.Vertices.length - 1), Scale: 1, Weight: 100, Type: 'Angle', Reflect: false });
    recalcMeta(data); return s.Output.length - 1;
  }
  function removeOutput(data, id, idx) {
    const s = findSetting(data, id); if (!s || idx < 0 || idx >= s.Output.length) return false;
    s.Output.splice(idx, 1); recalcMeta(data); return true;
  }
  function moveIO(data, id, kind, idx, dir) {
    const s = findSetting(data, id), arr = s?.[kind], dst = idx + dir;
    if (!arr || idx < 0 || dst < 0 || dst >= arr.length) return false;
    [arr[idx], arr[dst]] = [arr[dst], arr[idx]]; return true;
  }
  function editNorm(data, id, axis, key, rawVal) {
    const s = findSetting(data, id), v = parseFloat(rawVal);
    if (!s || !Number.isFinite(v)) return null;
    s.Normalization ||= { Position: { Minimum: -10, Default: 0, Maximum: 10 }, Angle: { Minimum: -10, Default: 0, Maximum: 10 } };
    s.Normalization[axis] ||= { Minimum: -10, Default: 0, Maximum: 10 };
    s.Normalization[axis][key] = v; return v;
  }

  // World-frame Cubism physics (gravity straight down (0,1); mathematically equivalent to CubismPhysics without anchor-orbit artifact)
  function dirToRad(fx, fy, tx, ty) {
    let r = Math.atan2(ty, tx) - Math.atan2(fy, fx);
    while (r < -Math.PI) r += Math.PI * 2;
    while (r > Math.PI) r -= Math.PI * 2;
    return r;
  }
  function createSim(setting, forces, fps = 60, init = { x: 0, angle: 0 }) {
    const w = forces?.Wind || { X: 0, Y: 0 }, wind = { x: w.X, y: w.Y };
    const normP = setting.Normalization?.Position || { Minimum: -10, Default: 0, Maximum: 10 };
    const thresh = 0.001 * Math.abs(normP.Maximum || 10), stepDt = 1 / (fps > 0 ? fps : 60);
    let remain = 0, lastAng = init.angle || 0, lastX = init.x || 0;
    const ps = (setting.Vertices || []).map((v, i) => ({
      x: v.Position?.X || 0, y: v.Position?.Y || 0, lx: v.Position?.X || 0, ly: v.Position?.Y || 0,
      vx: 0, vy: 0, mob: v.Mobility ?? 1, del: v.Delay ?? 1, acc: v.Acceleration ?? 1, rad: i ? (v.Radius ?? 0) : 0
    }));
    const tick = (tx, totalAngle) => {
      if (!ps.length) return;
      const dAngRad = ((totalAngle - lastAng) * Math.PI / 180) * (1 - 1 / AIR);
      const cd = Math.cos(dAngRad), sd = Math.sin(dAngRad);
      const ar = totalAngle * Math.PI / 180, dtx = tx - lastX;
      ps[0].x += dtx * Math.cos(ar);
      ps[0].y += dtx * Math.sin(ar);
      for (let i = 1; i < ps.length; i++) {
        const p = ps[i], par = ps[i - 1], delay = p.del * stepDt * 30;
        const dx = p.x - par.x, dy = p.y - par.y;
        p.lx = p.x; p.ly = p.y;
        p.x = par.x + (cd * dx - sd * dy) + p.vx * delay + wind.x * delay * delay;
        p.y = par.y + (sd * dx + cd * dy) + p.vy * delay + (p.acc + wind.y) * delay * delay;
        if (p.rad > 0) { const nx = p.x - par.x, ny = p.y - par.y, l = Math.hypot(nx, ny) || 1; p.x = par.x + nx / l * p.rad; p.y = par.y + ny / l * p.rad; }
        if (Math.abs(p.x - par.x) < thresh && Math.abs(dtx) < thresh) p.x = par.x;
        if (delay > 1e-6) { p.vx = (p.x - p.lx) / delay * p.mob; p.vy = (p.y - p.ly) / delay * p.mob; }
      }
      lastAng = totalAngle; lastX = tx;
    };
    const step = (dt, tx, totalAngle) => {
      remain += Math.min(Math.max(dt, 0), 0.1);
      while (remain >= stepDt) { tick(tx, totalAngle); remain -= stepDt; }
    };
    const outputs = () => (setting.Output || []).map(o => {
      const i = o.VertexIndex, scale = o.Scale ?? 1; let val = 0;
      if (i >= 1 && i < ps.length) {
        const par = ps[i - 1], cur = ps[i], dx = cur.x - par.x, dy = cur.y - par.y, pp = i >= 2 ? ps[i - 2] : null;
        const ar = lastAng * Math.PI / 180;
        const bx = pp ? par.x - pp.x : -Math.sin(ar), by = pp ? par.y - pp.y : Math.cos(ar);
        val = dirToRad(bx, by, dx, dy) * scale * ((o.Weight ?? 100) / 100) * (o.Reflect ? -1 : 1);
      }
      return { id: o.Destination?.Id || '?', val, max: Math.max(1, Math.abs(scale)) };
    });
    return { ps, step, outputs };
  }

  function normParam(u, norm, reflect) {
    const min = Math.min(norm.Minimum, norm.Maximum), max = Math.max(norm.Minimum, norm.Maximum), def = norm.Default ?? 0;
    const r = u > 0 ? def + u * (max - def) : u < 0 ? def + u * (def - min) : def;
    return reflect ? r : -r;
  }
  function evalInputs(setting, vals) {
    const np = setting.Normalization?.Position || { Minimum: -10, Default: 0, Maximum: 10 };
    const na = setting.Normalization?.Angle || { Minimum: -10, Default: 0, Maximum: 10 };
    let x = 0, angle = 0;
    for (const inp of setting.Input || []) {
      const id = inp.Source?.Id; if (!id) continue;
      const u = Math.max(-1, Math.min(1, vals[id] ?? 0)), w = (inp.Weight ?? 100) / 100;
      if (inp.Type === 'X') x += normParam(u, np, inp.Reflect) * w;
      else if (inp.Type === 'Angle') angle += normParam(u, na, inp.Reflect) * w;
    }
    return { x, angle };
  }
  const Core = { isPhysics, isCdi, normalizePhysics, entriesOf, statsOf, recalcMeta, nextId, missingRefs, transferGroups, renameGroup, addPendulum, removePendulum, movePendulum, editPendulum, deleteGroup, addInput, removeInput, addOutput, removeOutput, moveIO, editNorm, createSim, evalInputs, LIMITS };
  if (typeof module !== 'undefined' && module.exports) { module.exports = Core; return; }

  // --- DOM helpers (zero innerHTML => XSS-proof) ---
  const $ = (id) => document.getElementById(id);
  const ico = (id, cls = 'ic') => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    s.setAttribute('class', cls); u.setAttribute('href', `#${id}`); s.appendChild(u); return s;
  };
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k in n && k !== 'list') n[k] = v;
      else n.setAttribute(k, v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(c) : c);
    return n;
  };
  const btn = (txt, onclick, cls = 'btn-sec') => el('button', { class: cls, onclick }, txt);
  const iconBtn = (id, title, onclick, danger) => el('button', { class: `icon-btn${danger ? ' danger' : ''}`, title, onclick }, ico(id));
  const fillBox = (box, rows, empty) => box.replaceChildren(...(rows.length ? rows : [el('div', { class: 'list-empty' }, empty)]));

  // --- App State ---
  const state = {
    source: null, sourceName: '', targets: [], selected: new Set(), cdi: null,
    undo: [], active: null, expanded: new Set(), raf: 0,
    mounted: { key: '', data: null, cdi: null }
  };
  const stopAnim = () => { if (state.raf) { cancelAnimationFrame(state.raf); state.raf = 0; } };
  const closeModal = () => { $('modal-overlay').classList.remove('active'); $('modal-overlay').querySelector('.modal-content').classList.remove('wide'); };
  const openModal = (title, ...nodes) => {
    $('modal-overlay').querySelector('.modal-content').classList.remove('wide');
    $('modal-title').textContent = title;
    $('modal-body').replaceChildren(...nodes);
    $('modal-overlay').classList.add('active');
  };
  function openHelp() {
    const sec = (title, items, ordered = false, note = '') => el('div', { class: 'help-sec' },
      el('h3', {}, title),
      el(ordered ? 'ol' : 'ul', { class: 'help-list' }, ...items.map(([b, t]) => el('li', {}, b ? el('b', {}, b) : null, b ? '：' : null, t))),
      note && el('p', { class: 'help-note' }, note)
    );
    openModal('使い方・機能ガイド（Live2D物理演算移植ツール v0.3.0）',
      sec('このツールについて', [
        ['概要', 'Live2D Cubism の .physics3.json（物理演算設定）を、別モデルへ移植・編集・リアルタイムプレビューできるブラウザツールです。'],
        ['完全ローカル動作', '読み込んだファイルはすべてブラウザ内で処理され、外部サーバーへ一切送信されません（オフライン動作対応）。']
      ]),
      sec('基本の使い方（4 ステップ）', [
        ['ソースを読み込む', '左欄（ソースモデル）に移植元の .physics3.json をドロップまたは選択します。読み込みと同時に最初のグループが中央パネルに表示されます。'],
        ['ターゲットを読み込む', '右欄（ターゲットモデル）に移植先の .physics3.json（複数同時可）をドロップします。任意で .cdi3.json も一緒に入れるとパラメータ照合と入力補完が有効になります。'],
        ['確認・微調整・選択', '左または右のグループをクリックすると中央パネルで即座に編集・動作確認できます。左欄のチェックボックスで移植したいグループを選びます（全選択対応）。'],
        ['移植して書き出す', '右下の「移植実行」をクリックし、完了後に「物理設定を書き出し」で保存します（1 ファイルは JSON、複数ファイルは ZIP、先頭に merge_ が付きます）。']
      ], true),
      sec('中央エディタ＆振り子プレビューの機能', [
        ['ヘッダー', '現在の編集対象（オレンジ＝ソース／青＝ターゲット）を表示。グループ名の変更（Enter で確定）や、ターゲット側グループの直接削除が可能です。'],
        ['入力設定タブ', '角度・位置X の正規化範囲（最小〜中心〜最大）、入力パラメータの追加／削除／順序変更、種別（位置X／角度）、影響度%、反転、およびテスト入力スライダーと「自動」揺れ切替を操作できます。設定変更はシミュレーションを止めずに即時反映されます。'],
        ['出力設定タブ', '振り子 No・出力先パラメータ・影響度%・反転・倍率の編集と、現在の出力値をリアルタイムバーで確認できます。'],
        ['振り子の設定', '追加・複製・削除・順序変更（↑／↓）および「長さ／揺れやすさ／反応速度／収束の早さ」の数値編集に対応。削除や順序入替時は出力側の振り子 No も自動補正されます。'],
        ['振り子プレビュー', 'Cubism 公式演算式によるリアルタイム表示です。キャンバスを左右ドラッグすると選択中の入力行をテスト操作でき、マウスホイールで拡大縮小できます。ツールバーの「原寸／全体／↺／↻／0戻し／60fps⇔30fps」も利用可能です（↺／↻ は表示回転のみで重力方向には影響しません）。']
      ]),
      sec('安全機能・便利な使い方', [
        ['取り消し（Undo）', 'ターゲットへの読み込み・移植・編集・削除は最大 20 ステップまで上部の「取り消し」で元に戻せます。'],
        ['重複防止・参照不足チェック', '移植グループには自動で「(移植用)」が付き、同名グループはスキップされます。.cdi3.json 読み込み時は入力元（Source）と出力先（Destination）の Parameter／Part 欠落を「参照不足」として警告します。'],
        ['起動方法', 'index.html をダブルクリックするだけでサーバー不要で使えます。デスクトップアプリ（PWA）としてインストールしたい場合のみ run_as_pwa.bat を使用してください。']
      ], false, 'ヒント：このダイアログは Esc キーまたは背景クリックでも閉じられます。')
    );
    $('modal-overlay').querySelector('.modal-content').classList.add('wide');
  }
  const pushUndo = (snap = structuredClone(state.targets)) => {
    state.undo.push(snap); if (state.undo.length > MAX_UNDO) state.undo.shift();
  };
  const activeKey = (a) => !a ? '' : (a.kind === 'source' ? `S:${a.id}` : `T:${a.name}:${a.id}`);

  function resolveActive() {
    const a = state.active;
    if (a?.kind === 'source' && state.source) {
      const entry = entriesOf(state.source).find(e => e.dict.Id === a.id);
      if (entry) return { kind: 'source', data: state.source, label: state.sourceName, entry, isTarget: false };
    }
    if (a?.kind === 'target') {
      const tf = state.targets.find(t => t.name === a.name);
      const entry = tf && entriesOf(tf.data).find(e => e.dict.Id === a.id);
      if (entry) return { kind: 'target', data: tf.data, label: tf.name, entry, isTarget: true };
    }
    // Fallback to first available group
    if (state.source) {
      const first = entriesOf(state.source)[0];
      if (first) { state.active = { kind: 'source', id: first.dict.Id }; return { kind: 'source', data: state.source, label: state.sourceName, entry: first, isTarget: false }; }
    }
    for (const tf of state.targets) {
      const first = entriesOf(tf.data)[0];
      if (first) { state.active = { kind: 'target', name: tf.name, id: first.dict.Id }; return { kind: 'target', data: tf.data, label: tf.name, entry: first, isTarget: true }; }
    }
    state.active = null;
    return null;
  }

  function refreshSidebars() {
    for (const [p, src] of [['source', state.source], ['target', state.targets]]) {
      const st = statsOf(src);
      $(`${p}-groups`).textContent = st.groups; $(`${p}-inputs`).textContent = st.inputs;
      $(`${p}-outputs`).textContent = st.outputs; $(`${p}-vertices`).textContent = st.pendulums;
    }
    $('target-file-count').textContent = `${state.targets.length} ファイル`;
    $('target-cdi-status').textContent = state.cdi ? `照合中: ${state.cdi.name} (${state.cdi.params.size}件)` : '複数追加可・パラメータ照合対応';
    $('target-drop').classList.toggle('loaded', !!(state.targets.length || state.cdi));

    renderSourceList();
    renderTargetList();

    const selN = state.selected.size, tgtN = state.targets.length;
    $('transfer-btn').disabled = !(state.source && tgtN && selN);
    $('transfer-label').textContent = selN ? `選択中の ${selN} 件を移植実行` : '移植実行';
    $('download-btn').disabled = !tgtN;
    $('top-download-btn').disabled = !tgtN;
    $('download-label').textContent = tgtN ? `${tgtN}個のファイルを書き出し` : '物理設定を書き出し';
    $('top-dl-label').textContent = tgtN ? `書き出し (${tgtN})` : '書き出し';
    $('undo-btn').disabled = !state.undo.length;
  }

  function refreshAll() {
    const resolved = resolveActive();
    refreshSidebars();
    const key = activeKey(state.active);
    if (key !== state.mounted.key || resolved?.data !== state.mounted.data || state.cdi !== state.mounted.cdi) {
      mountInspector(resolved);
    }
  }

  function groupMain(dict, setting) {
    const miss = missingRefs(setting, state.cdi);
    return el('div', { class: 'g-main' },
      el('span', { class: 'g-name', title: dict.Name }, dict.Name),
      el('div', { class: 'g-meta' },
        `IN: ${setting.Input.length} | OUT: ${setting.Output.length} | 振り子: ${Math.max(0, setting.Vertices.length - 1)}`,
        miss.length > 0 && el('span', { class: 'warn-pill', title: miss.join(', ') }, `参照不足 ${miss.length}`)
      )
    );
  }

  function filteredSourceEntries() {
    if (!state.source) return [];
    const q = $('source-search').value.toLowerCase();
    return entriesOf(state.source).filter(({ dict }) => dict.Name.toLowerCase().includes(q));
  }

  function renderSourceList() {
    const box = $('source-list'), allBtn = $('select-all-btn');
    if (!state.source) {
      allBtn.disabled = true; allBtn.textContent = '全選択';
      return fillBox(box, [], 'ソースの .physics3.json をドロップまたは選択してください');
    }
    const items = filteredSourceEntries();
    allBtn.disabled = !items.length;
    const allChecked = items.length > 0 && items.every(({ dict }) => state.selected.has(dict.Id));
    allBtn.textContent = allChecked ? '選択解除' : '全選択';

    fillBox(box, items.map(({ dict, setting }) => {
      const inspecting = state.active?.kind === 'source' && state.active.id === dict.Id;
      const cb = el('input', {
        type: 'checkbox', checked: state.selected.has(dict.Id),
        onclick: (e) => e.stopPropagation(),
        onchange: () => {
          state.selected.has(dict.Id) ? state.selected.delete(dict.Id) : state.selected.add(dict.Id);
          refreshSidebars();
        }
      });
      return el('div', {
        class: `g-row${inspecting ? ' inspecting' : ''}`,
        onclick: () => { state.active = { kind: 'source', id: dict.Id }; refreshAll(); }
      }, cb, groupMain(dict, setting));
    }), '一致するグループがありません');
  }

  function renderTargetList() {
    const box = $('target-list');
    if (!state.targets.length) return fillBox(box, [], 'ターゲットの .physics3.json（複数可）や .cdi3.json をドロップしてください');
    const q = $('target-search').value.toLowerCase();
    const cards = [];

    state.targets.forEach((tf, idx) => {
      const all = entriesOf(tf.data);
      const nameHit = !q || tf.name.toLowerCase().includes(q);
      const matched = nameHit ? all : all.filter(({ dict }) => dict.Name.toLowerCase().includes(q));
      if (q && !nameHit && !matched.length) return;

      const isOpen = q ? true : state.expanded.has(tf.name);
      const head = el('div', {
        class: 't-head',
        onclick: () => { state.expanded.has(tf.name) ? state.expanded.delete(tf.name) : state.expanded.add(tf.name); renderTargetList(); }
      },
        ico('i-chev', isOpen ? 'ic' : 'ic rot'),
        el('div', { class: 'g-main' },
          el('span', { class: 'g-name', title: tf.name }, tf.name),
          el('div', { class: 'g-meta' }, `グループ: ${all.length}`)
        ),
        iconBtn('i-x', 'このファイルをリストから削除', (e) => {
          e.stopPropagation();
          pushUndo();
          state.targets.splice(idx, 1);
          state.expanded.delete(tf.name);
          refreshAll();
        }, true)
      );

      const card = el('div', { class: 't-card' }, head);
      if (isOpen) {
        const body = el('div', { class: 't-body' }, ...(matched.length ? matched.map(({ dict, setting }) => {
          const inspecting = state.active?.kind === 'target' && state.active.name === tf.name && state.active.id === dict.Id;
          return el('div', {
            class: `t-grp${inspecting ? ' inspecting' : ''}`,
            onclick: () => { state.active = { kind: 'target', name: tf.name, id: dict.Id }; refreshAll(); }
          },
            groupMain(dict, setting),
            iconBtn('i-x', 'このグループを削除', (e) => {
              e.stopPropagation();
              pushUndo();
              deleteGroup(tf.data, dict.Id);
              refreshAll();
            }, true)
          );
        }) : [el('div', { class: 'list-empty', style: 'padding:10px' }, 'グループがありません')]));
        card.appendChild(body);
      }
      cards.push(card);
    });

    fillBox(box, cards, '一致するターゲットがありません');
  }

  // --- Center Permanent Cubism Physics Inspector & Preview ---
  function mountInspector(resolved) {
    stopAnim();
    const host = $('inspector-host');
    state.mounted = { key: activeKey(state.active), data: resolved?.data || null, cdi: state.cdi };
    if (!resolved) {
      host.replaceChildren(el('div', { class: 'list-empty' },
        '左のソースまたは右のターゲットに .physics3.json を読み込むと、\nここで入力設定・出力設定・振り子設定とリアルタイムプレビューを常時編集できます。'));
      return;
    }

    const { data, label, entry: { dict, setting }, isTarget } = resolved;
    const id = dict.Id;
    setting.Normalization ||= { Position: { Minimum: -10, Default: 0, Maximum: 10 }, Angle: { Minimum: -10, Default: 0, Maximum: 10 } };
    setting.Normalization.Position ||= { Minimum: -10, Default: 0, Maximum: 10 };
    setting.Normalization.Angle ||= { Minimum: -10, Default: 0, Maximum: 10 };

    const msg = el('div', { class: 'warn-pill', style: 'align-self:flex-start;padding:3px 8px;font-size:11px', hidden: true });
    const setMsg = (t) => { msg.textContent = t || ''; msg.hidden = !t; };
    const nameIn = el('input', { class: 'field', value: dict.Name, style: 'flex:1;min-width:100px' });
    const applyRename = () => {
      if (nameIn.value.trim() === dict.Name) return;
      const snap = isTarget ? structuredClone(state.targets) : null, r = renameGroup(data, id, nameIn.value);
      if (!r.ok) return setMsg(r.error);
      if (snap) pushUndo(snap);
      setMsg('');
      refreshSidebars();
    };
    nameIn.onkeydown = (e) => { if (e.key === 'Enter') applyRename(); };

    const pVals = {}, pAuto = {}, pClock = {};
    let tab = 'in', selIn = 0, selOut = 0, selV = 1, drag = false;
    let viewScale = 0, viewAngle = 0, fps = data.Meta.Fps > 0 ? data.Meta.Fps : 60, sim;
    let inRefs = [], outRefs = [];
    const canvas = el('canvas', { class: 'pv-canvas' }), vBody = el('tbody'), ioHost = el('div', { class: 'insp-io' });
    const inSummary = el('span', { class: 'muted', style: 'margin-left:auto;font-size:11px' });
    const lenSummary = el('span', { class: 'muted', style: 'font-size:10.5px;font-weight:400' });
    const dlId = 'cdi-param-list', dl = el('datalist', { id: dlId }, ...(state.cdi ? [...state.cdi.params].map(p => el('option', { value: p })) : []));

    const fitScale = () => {
      const totalR = Math.max(10, setting.Vertices.reduce((a, v) => a + (v.Radius || 0), 0));
      const ch = Math.max(170, canvas.clientHeight || 220);
      viewScale = Math.max(1, Math.min(20, +((ch * 0.65) / totalR).toFixed(1)));
    };
    const syncParamKeys = () => {
      for (const x of setting.Input || []) { const pid = x.Source?.Id; if (pid && !(pid in pVals)) { pVals[pid] = 0; pAuto[pid] = false; pClock[pid] = 0; } }
    };
    const activePids = () => [...new Set((setting.Input || []).map(x => x.Source?.Id).filter(Boolean))];
    const defaultParam = (fallback) => state.cdi?.params.size ? [...state.cdi.params][0] : fallback;
    const commit = (fn, resetSim = true) => {
      if (isTarget) pushUndo();
      fn();
      if (resetSim) rebuild(); else { syncParamKeys(); renderIO(); refreshSidebars(); }
    };

    const tabInBtn = btn('入力設定', () => { tab = 'in'; renderIO(); }, 'pv-tab active');
    const tabOutBtn = btn('出力設定', () => { tab = 'out'; renderIO(); }, 'pv-tab');
    const fpsBtn = btn(`${fps}fps`, () => { fps = fps === 60 ? 30 : 60; fpsBtn.textContent = `${fps}fps`; rebuild(); }, 'pv-tool');
    const resetInBtn = btn('0戻し', () => {
      Object.keys(pVals).forEach(k => { pVals[k] = 0; pAuto[k] = false; });
      inRefs.forEach(r => { r.rng.value = 0; r.val.textContent = '0.00'; r.btn.classList.remove('active'); });
    }, 'pv-tool');

    const delBtn = btn('削除', () => commit(() => {
      const r = removePendulum(data, id, selV);
      if (r.ok) { setMsg(r.clamped ? `出力の振り子Noを補正しました (${r.clamped}件)` : ''); selV = Math.min(selV, setting.Vertices.length - 1); }
    }));
    const addBtn = btn('追加', () => commit(() => { addPendulum(data, id); selV = setting.Vertices.length - 1; viewScale = 0; setMsg(''); }));
    const dupBtn = btn('複製', () => commit(() => { addPendulum(data, id, selV); selV = setting.Vertices.length - 1; viewScale = 0; setMsg(''); }));
    const upBtn = btn('↑', () => commit(() => { if (movePendulum(data, id, selV, -1)) selV--; }));
    const dnBtn = btn('↓', () => commit(() => { if (movePendulum(data, id, selV, 1)) selV++; }));

    const selectOpt = (opts, cur, onchange) => {
      const s = el('select', { class: 'pv-sel', onclick: e => e.stopPropagation(), onchange }, ...opts.map(([v, t]) => el('option', { value: v }, t)));
      s.value = String(cur); return s;
    };

    const renderIO = () => {
      syncParamKeys();
      tabInBtn.textContent = `入力設定 (${setting.Input.length})`;
      tabOutBtn.textContent = `出力設定 (${setting.Output.length})`;
      tabInBtn.classList.toggle('active', tab === 'in');
      tabOutBtn.classList.toggle('active', tab === 'out');
      inRefs = []; outRefs = [];
      const miss = new Set(missingRefs(setting, state.cdi));

      if (tab === 'in') {
        selIn = Math.max(0, Math.min(selIn, setting.Input.length - 1));
        const normIn = (axis, key) => el('input', {
          class: 'pv-num', type: 'number', step: 1, value: setting.Normalization[axis][key],
          onchange: (e) => commit(() => { const v = editNorm(data, id, axis, key, e.target.value); if (v != null) e.target.value = v; }, false)
        });
        const normBar = el('div', { class: 'pv-norm' },
          el('span', { style: 'font-weight:700;color:var(--fg)' }, '正規化:'),
          el('span', { class: 'pv-norm-grp' }, '角度', normIn('Angle', 'Minimum'), '〜', normIn('Angle', 'Default'), '〜', normIn('Angle', 'Maximum')),
          el('span', { class: 'pv-norm-grp' }, '位置X', normIn('Position', 'Minimum'), '〜', normIn('Position', 'Default'), '〜', normIn('Position', 'Maximum'))
        );
        const tools = el('div', { class: 'pv-row' },
          btn('追加', () => commit(() => { selIn = addInput(data, id, defaultParam('ParamAngleX')); }, false)),
          el('button', { class: 'btn-sec', disabled: !setting.Input.length, onclick: () => commit(() => { removeInput(data, id, selIn); selIn = Math.max(0, selIn - 1); }, false) }, '削除'),
          el('button', { class: 'btn-sec', disabled: selIn <= 0, onclick: () => commit(() => { if (moveIO(data, id, 'Input', selIn, -1)) selIn--; }, false) }, '↑'),
          el('button', { class: 'btn-sec', disabled: selIn >= setting.Input.length - 1, onclick: () => commit(() => { if (moveIO(data, id, 'Input', selIn, 1)) selIn++; }, false) }, '↓')
        );
        const rows = setting.Input.map((inp, i) => {
          const pid = inp.Source?.Id || '';
          const valEl = el('span', { class: 'muted', style: 'display:inline-block;width:30px;text-align:right;font-size:10.5px' }, (pVals[pid] || 0).toFixed(2));
          const ab = btn('自動', (e) => {
            e.stopPropagation(); if (!pid) return;
            pAuto[pid] = !pAuto[pid];
            inRefs.forEach(r => { if (r.pid === pid) r.btn.classList.toggle('active', pAuto[pid]); });
          }, `btn-sec${pAuto[pid] ? ' active' : ''}`);
          ab.style.padding = '1px 6px'; ab.style.fontSize = '10px';
          const rng = el('input', {
            class: 'pv-mini-rng', type: 'range', min: -1, max: 1, step: 0.02, value: pVals[pid] || 0,
            onclick: e => e.stopPropagation(),
            oninput: (e) => {
              if (!pid) return;
              pAuto[pid] = false; pVals[pid] = parseFloat(e.target.value);
              inRefs.forEach(r => { if (r.pid === pid) { r.rng.value = pVals[pid]; r.val.textContent = pVals[pid].toFixed(2); r.btn.classList.remove('active'); } });
            }
          });
          inRefs.push({ pid, rng, val: valEl, btn: ab });
          return el('tr', { class: i === selIn ? 'selected' : '', onclick: () => { selIn = i; renderIO(); } },
            el('td', {}, el('input', {
              class: `pv-txt${miss.has(pid) ? ' warn' : ''}`, list: dlId, value: pid,
              onclick: e => e.stopPropagation(),
              onchange: (e) => commit(() => { inp.Source = { Target: inp.Source?.Target || 'Parameter', Id: e.target.value.trim() }; }, false)
            })),
            el('td', {}, selectOpt([['X', '位置X'], ['Angle', '角度']], inp.Type === 'X' ? 'X' : 'Angle', (e) => commit(() => { inp.Type = e.target.value; }, false))),
            el('td', {}, el('input', {
              class: 'pv-num', type: 'number', min: 0, max: 100, step: 5, value: inp.Weight ?? 100,
              onclick: e => e.stopPropagation(),
              onchange: (e) => commit(() => { inp.Weight = Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)); }, false)
            })),
            el('td', { style: 'text-align:center' }, el('input', {
              type: 'checkbox', checked: !!inp.Reflect, onclick: e => e.stopPropagation(),
              onchange: (e) => commit(() => { inp.Reflect = e.target.checked; }, false)
            })),
            el('td', {}, rng, ' ', valEl, ' ', ab)
          );
        });
        const tbl = el('table', { class: 'pv-tbl' },
          el('thead', {}, el('tr', {}, ...['入力', '種別', '影響度%', '反転', 'テスト入力'].map(h => el('th', {}, h)))),
          el('tbody', {}, ...(rows.length ? rows : [el('tr', {}, el('td', { colspan: 5, style: 'text-align:center;color:var(--muted);padding:10px' }, '入力設定がありません'))])));
        ioHost.replaceChildren(normBar, tools, el('div', { class: 'pv-scroll' }, tbl));
      } else {
        selOut = Math.max(0, Math.min(selOut, setting.Output.length - 1));
        const tools = el('div', { class: 'pv-row' },
          btn('追加', () => commit(() => { selOut = addOutput(data, id, defaultParam('ParamPhysics')); }, false)),
          el('button', { class: 'btn-sec', disabled: !setting.Output.length, onclick: () => commit(() => { removeOutput(data, id, selOut); selOut = Math.max(0, selOut - 1); }, false) }, '削除'),
          el('button', { class: 'btn-sec', disabled: selOut <= 0, onclick: () => commit(() => { if (moveIO(data, id, 'Output', selOut, -1)) selOut--; }, false) }, '↑'),
          el('button', { class: 'btn-sec', disabled: selOut >= setting.Output.length - 1, onclick: () => commit(() => { if (moveIO(data, id, 'Output', selOut, 1)) selOut++; }, false) }, '↓')
        );
        const vOpts = setting.Vertices.slice(1).map((_, k) => [k + 1, k + 1]);
        const rows = setting.Output.map((out, i) => {
          const oid = out.Destination?.Id || '';
          const fill = el('div', { class: 'pv-fill' }), num = el('span', { class: 'muted', style: 'display:inline-block;width:42px;text-align:right;font-size:10.5px' }, '0.00');
          outRefs.push({ fill, num });
          return el('tr', { class: i === selOut ? 'selected' : '', onclick: () => { selOut = i; renderIO(); } },
            el('td', {}, selectOpt(vOpts, out.VertexIndex, (e) => commit(() => { out.VertexIndex = parseInt(e.target.value, 10) || 1; }, false))),
            el('td', {}, el('input', {
              class: `pv-txt${miss.has(oid) ? ' warn' : ''}`, style: 'width:154px', list: dlId, value: oid,
              onclick: e => e.stopPropagation(),
              onchange: (e) => commit(() => { out.Destination = { Target: out.Destination?.Target || 'Parameter', Id: e.target.value.trim() }; }, false)
            })),
            el('td', {}, el('input', {
              class: 'pv-num', type: 'number', min: 0, max: 100, step: 5, value: out.Weight ?? 100,
              onclick: e => e.stopPropagation(),
              onchange: (e) => commit(() => { out.Weight = Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)); }, false)
            })),
            el('td', { style: 'text-align:center' }, el('input', {
              type: 'checkbox', checked: !!out.Reflect, onclick: e => e.stopPropagation(),
              onchange: (e) => commit(() => { out.Reflect = e.target.checked; }, false)
            })),
            el('td', {}, el('input', {
              class: 'pv-num', type: 'number', step: 0.1, value: out.Scale ?? 1,
              onclick: e => e.stopPropagation(),
              onchange: (e) => commit(() => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) out.Scale = v; }, false)
            })),
            el('td', {}, el('div', { class: 'pv-track' }, fill), ' ', num)
          );
        });
        const tbl = el('table', { class: 'pv-tbl' },
          el('thead', {}, el('tr', {}, ...['No', '出力', '影響度%', '反転', '倍率', '現在出力'].map(h => el('th', {}, h)))),
          el('tbody', {}, ...(rows.length ? rows : [el('tr', {}, el('td', { colspan: 6, style: 'text-align:center;color:var(--muted);padding:10px' }, '出力設定がありません'))])));
        ioHost.replaceChildren(tools, el('div', { class: 'pv-scroll' }, tbl));
      }
    };

    const numCell = (no, field, val, step) => {
      const [min, max] = LIMITS[field];
      return el('td', {}, el('input', {
        class: 'pv-num', type: 'number', min, max, step, value: val,
        onclick: (e) => {
          e.stopPropagation(); selV = no;
          [...vBody.children].forEach((tr, k) => tr.classList.toggle('selected', k + 1 === no));
          upBtn.disabled = selV <= 1; dnBtn.disabled = selV >= setting.Vertices.length - 1;
        },
        onchange: (e) => commit(() => { const v = editPendulum(data, id, no, field, e.target.value); if (v != null) e.target.value = v; })
      }));
    };

    const rebuild = () => {
      syncParamKeys();
      sim = createSim(setting, data.Meta.EffectiveForces, fps, evalInputs(setting, pVals));
      if (!viewScale) fitScale();
      const totalR = setting.Vertices.reduce((a, v) => a + (v.Radius || 0), 0);
      lenSummary.textContent = `${Math.max(0, setting.Vertices.length - 1)}段 ／ 合計長 ${totalR.toFixed(1)}`;
      delBtn.disabled = setting.Vertices.length <= 2;
      upBtn.disabled = selV <= 1;
      dnBtn.disabled = selV >= setting.Vertices.length - 1;
      vBody.replaceChildren(...setting.Vertices.slice(1).map((v, idx) => {
        const no = idx + 1;
        return el('tr', { class: no === selV ? 'selected' : '', onclick: () => { selV = no; rebuild(); } },
          el('td', {}, no),
          numCell(no, 'Radius', v.Radius ?? 10, 0.5),
          numCell(no, 'Mobility', v.Mobility ?? 0.95, 0.01),
          numCell(no, 'Delay', v.Delay ?? 0.9, 0.05),
          numCell(no, 'Acceleration', v.Acceleration ?? 1.5, 0.1));
      }));
      renderIO();
      refreshSidebars();
    };

    // Dragging on canvas drives the selected input row (never cancels opposite-Reflect rows)
    const dragPid = () => setting.Input[selIn]?.Source?.Id || setting.Input[0]?.Source?.Id || null;
    const setPtr = (e) => {
      const pid = dragPid(); if (!pid) return;
      const r = canvas.getBoundingClientRect(), u = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2.2));
      pVals[pid] = -u;
      inRefs.forEach(c => { if (c.pid === pid) { c.rng.value = pVals[pid]; c.val.textContent = pVals[pid].toFixed(2); } });
    };
    canvas.onpointerdown = (e) => {
      const pid = dragPid(); if (!pid) return;
      drag = true; pAuto[pid] = false;
      inRefs.forEach(c => { if (c.pid === pid) c.btn.classList.remove('active'); });
      canvas.setPointerCapture(e.pointerId); setPtr(e);
    };
    canvas.onpointermove = (e) => { if (drag) setPtr(e); };
    canvas.onpointerup = canvas.onpointercancel = () => {
      drag = false;
      const pid = dragPid(); if (!pid) return;
      pVals[pid] = 0;
      inRefs.forEach(c => { if (c.pid === pid) { c.rng.value = 0; c.val.textContent = '0.00'; } });
    };
    canvas.onwheel = (e) => { e.preventDefault(); viewScale = Math.max(1, Math.min(50, +(viewScale * (e.deltaY < 0 ? 1.15 : 0.87)).toFixed(1))); };

    const srcPill = el('span', {
      class: `src-pill${isTarget ? ' tgt' : ''}`,
      style: 'max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex-shrink:0',
      title: isTarget ? `Target: ${label}` : `Source: ${label}`
    }, isTarget ? `Target: ${label}` : 'Source');

    const head = el('div', { class: 'insp-head' },
      srcPill, nameIn, btn('名前変更', applyRename),
      isTarget && btn('削除', () => { pushUndo(); deleteGroup(data, id); refreshAll(); }, 'btn-danger')
    );

    const vTable = el('table', { class: 'pv-tbl center-first' },
      el('thead', {}, el('tr', {}, ...['No', '長さ', '揺れやすさ', '反応速度', '収束の早さ'].map(h => el('th', {}, h)))), vBody);

    const pendCard = el('div', { class: 'sub-card' },
      el('div', { class: 'sub-title' }, el('span', {}, '振り子の設定'), lenSummary),
      el('div', { class: 'pv-row' }, addBtn, dupBtn, delBtn, upBtn, dnBtn),
      el('div', { class: 'pv-scroll' }, vTable)
    );

    const stageCard = el('div', { class: 'sub-card' },
      el('div', { class: 'sub-title' }, el('span', {}, '振り子プレビュー'), el('span', { class: 'muted', style: 'font-size:10px;font-weight:400' }, 'ドラッグ入力／ホイール拡大')),
      el('div', { class: 'pv-stage' }, canvas,
        el('div', { class: 'pv-tools' },
          btn('原寸', () => { viewScale = 10; viewAngle = 0; }, 'pv-tool'),
          btn('全体', () => { fitScale(); viewAngle = 0; }, 'pv-tool'),
          btn('↺', () => { viewAngle = ((viewAngle - 45 + 180) % 360 + 360) % 360 - 180; }, 'pv-tool'),
          btn('↻', () => { viewAngle = ((viewAngle + 45 + 180) % 360 + 360) % 360 - 180; }, 'pv-tool'),
          resetInBtn, fpsBtn
        ))
    );

    host.replaceChildren(
      dl, head, msg,
      el('div', { class: 'insp-tabs' }, tabInBtn, tabOutBtn, inSummary),
      ioHost,
      el('div', { class: 'insp-bottom' }, pendCard, stageCard)
    );
    rebuild();

    let lastT = performance.now();
    const draw = (now) => {
      const dt = Math.min((now - lastT) / 1000, 0.1); lastT = now;
      for (const pid of activePids()) {
        if (pAuto[pid]) {
          pClock[pid] += dt; pVals[pid] = Math.sin(pClock[pid] * 2.6);
          inRefs.forEach(c => { if (c.pid === pid) { c.rng.value = pVals[pid]; c.val.textContent = pVals[pid].toFixed(2); } });
        }
      }
      const ev = evalInputs(setting, pVals), np = setting.Normalization.Position;
      const curX = ev.x, curA = ev.angle;
      const pMin = Math.min(np.Minimum, np.Maximum), pMax = Math.max(np.Minimum, np.Maximum);
      inSummary.textContent = `位置X: ${curX.toFixed(1)} ／ 角度: ${curA.toFixed(1)}°`;
      sim.step(dt, curX, curA);

      const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth || 260, h = canvas.clientHeight || 200;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d'), sc = viewScale, ox = w / 2, oy = Math.round(h * 0.22) + 0.5;
      const dispAng = viewAngle + curA, vRad = viewAngle * Math.PI / 180, dRad = dispAng * Math.PI / 180;
      const cv = Math.cos(vRad), sv = Math.sin(vRad);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#f7f7f7'; ctx.fillRect(0, 0, w, h);

      const span = Math.hypot(w, h) + Math.abs(curX) * sc, stepPx = Math.max(12, sc * 5);
      ctx.save(); ctx.translate(ox, oy); ctx.rotate(dRad); ctx.translate(-curX * sc, 0);
      ctx.strokeStyle = '#e3e3e3'; ctx.lineWidth = 1; ctx.beginPath();
      for (let gx = -Math.ceil(span / stepPx) * stepPx; gx <= span; gx += stepPx) { ctx.moveTo(gx, -span); ctx.lineTo(gx, span); }
      ctx.stroke();
      ctx.strokeStyle = '#bcbcbc'; ctx.beginPath();
      ctx.moveTo(-span, 0); ctx.lineTo(span, 0); ctx.moveTo(0, -span); ctx.lineTo(0, span); ctx.stroke();
      ctx.strokeStyle = '#888'; ctx.lineWidth = 2; ctx.beginPath();
      ctx.moveTo(pMin * sc, 0); ctx.lineTo(pMax * sc, 0);
      ctx.moveTo(pMin * sc, -4); ctx.lineTo(pMin * sc, 4);
      ctx.moveTo(pMax * sc, -4); ctx.lineTo(pMax * sc, 4);
      ctx.stroke();
      ctx.restore();

      const p0 = sim.ps[0] || { x: 0, y: 0 };
      const pts = sim.ps.map(p => {
        const rx = p.x - p0.x, ry = p.y - p0.y;
        return [ox + (rx * cv - ry * sv) * sc, oy + (rx * sv + ry * cv) * sc];
      });
      ctx.strokeStyle = '#555'; ctx.lineWidth = 2; ctx.beginPath();
      pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
      ctx.stroke();
      ctx.font = '11px sans-serif';
      pts.forEach(([px, py], i) => {
        if (i === selV) { ctx.fillStyle = 'rgba(22,119,255,0.22)'; ctx.beginPath(); ctx.arc(px, py, 9, 0, Math.PI * 2); ctx.fill(); }
        ctx.fillStyle = i ? '#1677ff' : '#111';
        ctx.beginPath(); ctx.arc(px, py, i ? 4.8 : 5.2, 0, Math.PI * 2); ctx.fill();
        if (i) { ctx.fillStyle = '#1677ff'; ctx.fillText(String(i), px + 8, py + 4); }
      });
      ctx.fillStyle = '#222'; ctx.font = '11px sans-serif';
      ctx.fillText(`Scale: ${viewScale.toFixed(1)}`, 8, 16);
      ctx.fillText(`Angle: ${dispAng.toFixed(1)}`, 8, 30);

      sim.outputs().forEach((o, i) => {
        const b = outRefs[i]; if (!b) return;
        const pct = Math.max(-1, Math.min(1, o.val / o.max)) * 50;
        b.fill.style.left = `${pct >= 0 ? 50 : 50 + pct}%`; b.fill.style.width = `${Math.abs(pct)}%`; b.num.textContent = o.val.toFixed(2);
      });
      state.raf = requestAnimationFrame(draw);
    };
    state.raf = requestAnimationFrame(draw);
  }

  async function processFiles(files, kind) {
    if (kind === 'source') {
      const f = files[0]; if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (isCdi(data) && !isPhysics(data)) return openModal('ファイル種別エラー', el('p', {}, 'これは .cdi3.json です。右側のターゲット欄にドロップしてください。'));
        if (!isPhysics(data)) return openModal('ファイルエラー', el('p', {}, '無効な .physics3.json 形式です。'));
        state.source = normalizePhysics(data); state.sourceName = f.name; state.selected.clear();
        $('source-filename').textContent = f.name;
        $('source-sub').textContent = 'クリックまたはドロップで変更';
        $('source-badge').hidden = false;
        $('source-drop').classList.add('loaded');
        const first = entriesOf(state.source)[0];
        if (first) state.active = { kind: 'source', id: first.dict.Id };
      } catch { openModal('解析エラー', el('p', {}, `${f.name} の JSON 解析に失敗しました。`)); }
      return refreshAll();
    }
    const added = [], errors = []; let newCdi = null;
    for (const f of files) {
      if (!f.name.toLowerCase().endsWith('.json')) { errors.push(`${f.name} (JSON 以外)`); continue; }
      try {
        const data = JSON.parse(await f.text());
        if (isPhysics(data)) added.push({ name: f.name, data: normalizePhysics(data) });
        else if (isCdi(data)) newCdi = { name: f.name, params: new Set(data.Parameters.map(p => p.Id)), parts: Array.isArray(data.Parts) ? new Set(data.Parts.map(p => p.Id)) : null };
        else errors.push(`${f.name} (未対応の JSON)`);
      } catch { errors.push(`${f.name} (JSON 解析エラー)`); }
    }
    if (added.length) {
      pushUndo();
      for (const t of added) {
        const i = state.targets.findIndex(x => x.name === t.name);
        if (i >= 0) state.targets[i] = t; else state.targets.push(t);
        state.expanded.add(t.name);
      }
    }
    if (newCdi) state.cdi = newCdi;
    refreshAll();
    if (errors.length) openModal('読み込み警告', el('p', {}, '以下のファイルは読み込めませんでした：'), el('div', { class: 'warn-list' }, ...errors.map(x => el('div', {}, x))));
  }

  function doTransfer() {
    if (!state.source || !state.targets.length || !state.selected.size) return;
    const snap = structuredClone(state.targets), res = transferGroups(state.source, state.selected, state.targets, state.cdi);
    if (res.applied > 0) { pushUndo(snap); state.targets.forEach(tf => state.expanded.add(tf.name)); }
    refreshAll();
    const nodes = [el('p', {}, res.applied ? `${res.applied} 件のグループを移植しました。` : '新しく移植されたグループはありません。')];
    if (res.duplicates.length) nodes.push(el('p', { style: 'margin-top:8px' }, `重複によりスキップ (${res.duplicates.length} 件)：`), el('div', { class: 'warn-list' }, ...res.duplicates.map(x => el('div', {}, x))));
    if (res.missing.length) nodes.push(el('p', { class: 'warn-pill', style: 'display:inline-block;margin-top:10px;padding:2px 7px' }, '移植先のパラメータ一覧に無い参照があります'), el('div', { class: 'warn-list' }, ...res.missing.map(x => el('div', {}, x))));
    openModal(res.duplicates.length ? (res.applied ? '一部重複あり（移植完了）' : '重複エラー') : '移植完了', ...nodes);
  }

  async function doDownload() {
    if (!state.targets.length) return;
    let blob, fileName;
    if (state.targets.length === 1) {
      blob = new Blob([JSON.stringify(state.targets[0].data, null, 4)], { type: 'application/json;charset=utf-8' });
      fileName = `merge_${state.targets[0].name}`;
    } else {
      if (typeof JSZip === 'undefined') return openModal('エラー', el('p', {}, 'JSZip ライブラリが読み込まれていません。'));
      const zip = new JSZip();
      state.targets.forEach(tf => zip.file(`merge_${tf.name}`, JSON.stringify(tf.data, null, 4)));
      blob = await zip.generateAsync({ type: 'blob' }); fileName = `merge_physics_${Date.now()}.zip`;
    }
    if (window.pywebview?.api?.save_file) {
      const r = new FileReader();
      r.onload = () => window.pywebview.api.save_file(fileName, r.result.split(',')[1]);
      r.onerror = () => openModal('保存エラー', el('p', {}, '書き出しデータの変換に失敗しました。'));
      return r.readAsDataURL(blob);
    }
    const url = URL.createObjectURL(blob), a = el('a', { href: url, download: fileName });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function bindZone(cardSel, dropId, inputId, kind) {
    const card = document.querySelector(cardSel), drop = $(dropId), inp = $(inputId);
    drop.onclick = (e) => { if (e.target !== inp) inp.click(); };
    drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inp.click(); } };
    inp.onchange = async (e) => { await processFiles(e.target.files, kind); inp.value = ''; };
    card.ondragover = (e) => { e.preventDefault(); card.classList.add('dragover'); };
    card.ondragleave = (e) => { if (!card.contains(e.relatedTarget)) card.classList.remove('dragover'); };
    card.ondrop = (e) => { e.preventDefault(); card.classList.remove('dragover'); processFiles(e.dataTransfer.files, kind); };
  }

  window.addEventListener('DOMContentLoaded', () => {
    bindZone('.source-card', 'source-drop', 'source-input', 'source');
    bindZone('.target-card', 'target-drop', 'target-input', 'target');
    $('source-search').oninput = renderSourceList;
    $('target-search').oninput = renderTargetList;
    $('select-all-btn').onclick = () => {
      const items = filteredSourceEntries(); if (!items.length) return;
      const allChecked = items.every(({ dict }) => state.selected.has(dict.Id));
      items.forEach(({ dict }) => allChecked ? state.selected.delete(dict.Id) : state.selected.add(dict.Id));
      refreshSidebars();
    };
    $('transfer-btn').onclick = doTransfer;
    $('download-btn').onclick = doDownload;
    $('top-download-btn').onclick = doDownload;
    $('help-btn').onclick = openHelp;
    $('undo-btn').onclick = () => { if (!state.undo.length) return; closeModal(); state.targets = state.undo.pop(); refreshAll(); };
    $('reset-btn').onclick = () => { if (confirm('読み込んだ内容を破棄してリセットしますか？')) location.reload(); };
    $('modal-ok').onclick = closeModal;
    $('modal-overlay').onclick = (e) => { if (e.target === $('modal-overlay')) closeModal(); };
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
    refreshAll();
    if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
})();
