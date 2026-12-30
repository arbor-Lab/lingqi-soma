/* CompanionBot — Memory Constellation Graph (standalone dual-mode: Main UI + Web Worker)
 * Strict CSP compatible: no eval, no new Function, no blob: Worker, no external assets.
 * Self-hosted Worker loads this exact script URL via new Worker(SCRIPT_URL).
 */
(function () {
  'use strict';

  var IS_WORKER = (typeof window === 'undefined') &&
    (typeof self !== 'undefined') &&
    (typeof self.importScripts === 'function');

  // =========================================================================
  // Shared constants
  // =========================================================================
  var NODE_TYPES = ['persona', 'memory', 'person', 'place', 'event', 'preference'];
  var FILTER_NODE_TYPES = ['memory', 'person', 'place', 'event', 'preference'];
  var EDGE_TYPES = ['mention', 'causal', 'semantic', 'temporal', 'core'];
  var FILTER_EDGE_TYPES = ['mention', 'causal', 'semantic', 'temporal'];

  var NODE_TYPE_META = {
    persona: { label: '人格中心', shape: 'star' },
    memory: { label: '记忆', shape: 'circle' },
    person: { label: '人物', shape: 'diamond' },
    place: { label: '地点', shape: 'hexagon' },
    event: { label: '事件', shape: 'square' },
    preference: { label: '偏好', shape: 'heartdot' },
  };

  var EDGE_TYPE_META = {
    core: { label: '星轨', ideal: 152, strength: 0.055 },
    mention: { label: '提及', ideal: 104, strength: 0.16 },
    causal: { label: '因果', ideal: 132, strength: 0.14 },
    semantic: { label: '语义', ideal: 155, strength: 0.09 },
    temporal: { label: '时间', ideal: 122, strength: 0.065 },
  };

  var ANNOTATION_KEY = 'cb:memory-graph:annotations:v1';
  var GRAPH_VIEW_PREF_KEY = 'cb:memory-graph:view:v1';

  // =========================================================================
  // Pure Barnes-Hut Quadtree + ForceSimulation (shared by Worker & fallback)
  // =========================================================================
  function QuadNode(x0, y0, size) {
    this.x0 = x0;
    this.y0 = y0;
    this.size = size;
    this.mass = 0;
    this.cx = 0;
    this.cy = 0;
    this.index = -1;
    this.children = null;
  }

  function quadInsert(root, idx, px, py) {
    var cur = root;
    var depth = 0;
    while (depth < 24) {
      var prevMass = cur.mass;
      var newMass = prevMass + 1;
      cur.cx = (cur.cx * prevMass + px) / newMass;
      cur.cy = (cur.cy * prevMass + py) / newMass;
      cur.mass = newMass;

      if (cur.children === null) {
        if (cur.index === -1) {
          cur.index = idx;
          return;
        }
        // Subdivide
        var half = cur.size * 0.5;
        var x0 = cur.x0;
        var y0 = cur.y0;
        cur.children = [
          new QuadNode(x0, y0, half),
          new QuadNode(x0 + half, y0, half),
          new QuadNode(x0, y0 + half, half),
          new QuadNode(x0 + half, y0 + half, half),
        ];
        var oldIdx = cur.index;
        cur.index = -1;
        // Re-insert old point into child using its known coords via caller helper?
        // Instead store point coordinates directly in a side lookup (bound below).
        quadPlaceLeaf(cur, oldIdx);
      }
      var midX = cur.x0 + cur.size * 0.5;
      var midY = cur.y0 + cur.size * 0.5;
      var q = (px >= midX ? 1 : 0) + (py >= midY ? 2 : 0);
      cur = cur.children[q];
      depth++;
    }
  }

  // Dedicated coords holder to avoid closure allocation per insert
  var _qtX = null;
  var _qtY = null;

  function quadPlaceLeaf(parent, oldIdx) {
    var ox = _qtX[oldIdx];
    var oy = _qtY[oldIdx];
    var midX = parent.x0 + parent.size * 0.5;
    var midY = parent.y0 + parent.size * 0.5;
    var q = (ox >= midX ? 1 : 0) + (oy >= midY ? 2 : 0);
    var child = parent.children[q];
    child.index = oldIdx;
    child.mass = 1;
    child.cx = ox;
    child.cy = oy;
  }

  function ForceSimulation() {
    this.count = 0;
    this.x = new Float32Array(0);
    this.y = new Float32Array(0);
    this.vx = new Float32Array(0);
    this.vy = new Float32Array(0);
    this.r = new Float32Array(0);
    this.pinned = new Uint8Array(0);
    this.orbit = new Float32Array(0);
    this.charge = new Float32Array(0);
    this.edges = [];
    this.alpha = 1.0;
    this.alphaMin = 0.004;
    this.alphaDecay = 0.022;
    this.velocityDecay = 0.62;
    this.theta = 0.85;
    this.thetaSq = this.theta * this.theta;
    this.dragIndex = -1;
    this.dragX = 0;
    this.dragY = 0;
  }

  ForceSimulation.prototype.init = function (nodes, edges) {
    var n = nodes.length;
    this.count = n;
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.r = new Float32Array(n);
    this.pinned = new Uint8Array(n);
    this.orbit = new Float32Array(n);
    this.charge = new Float32Array(n);

    var GOLDEN = 2.399963229728653;
    var spread = Math.max(1, Math.sqrt(Math.max(n, 8) / 24));

    for (var i = 0; i < n; i++) {
      var nd = nodes[i];
      var type = nd.type || 'memory';
      var imp = typeof nd.importance === 'number' ? nd.importance : 0.5;
      this.r[i] = typeof nd.radius === 'number' ? nd.radius : 10;
      this.pinned[i] = nd.pinned ? 1 : 0;

      // Constellation orbital radius by type & importance
      var orbitR;
      if (type === 'persona') {
        orbitR = 0;
        this.charge[i] = -820;
      } else if (type === 'memory') {
        orbitR = (132 + (1 - Math.max(0, Math.min(1, imp))) * 210) * spread;
        this.charge[i] = -310 - imp * 110;
      } else {
        // Entities sit on mid ring
        orbitR = (170 + ((i * 37) % 95)) * spread;
        this.charge[i] = -340;
      }
      this.orbit[i] = orbitR;

      if (type === 'persona') {
        this.x[i] = 0;
        this.y[i] = 0;
      } else if (typeof nd.x === 'number' && isFinite(nd.x) && typeof nd.y === 'number' && isFinite(nd.y)) {
        this.x[i] = nd.x;
        this.y[i] = nd.y;
      } else {
        var angle = i * GOLDEN;
        var jitter = 0.88 + ((i * 19) % 25) / 100;
        this.x[i] = Math.cos(angle) * orbitR * jitter;
        this.y[i] = Math.sin(angle) * orbitR * jitter;
      }
    }

    var builtEdges = [];
    for (var j = 0; j < edges.length; j++) {
      var e = edges[j];
      if (e.s < 0 || e.s >= n || e.t < 0 || e.t >= n || e.s === e.t) continue;
      var meta = EDGE_TYPE_META[e.type] || EDGE_TYPE_META.mention;
      builtEdges.push({
        s: e.s,
        t: e.t,
        ideal: meta.ideal * (0.9 + (spread - 1) * 0.25),
        strength: meta.strength * (typeof e.weight === 'number' ? Math.max(0.45, Math.min(1.4, e.weight)) : 1),
      });
    }
    this.edges = builtEdges;
    this.alpha = 1.0;
    this.dragIndex = -1;
  };

  ForceSimulation.prototype.reheat = function (targetAlpha) {
    this.alpha = Math.max(this.alpha, typeof targetAlpha === 'number' ? targetAlpha : 0.65);
  };

  ForceSimulation.prototype.setDrag = function (idx, x, y) {
    if (idx < 0 || idx >= this.count) return;
    this.dragIndex = idx;
    this.dragX = x;
    this.dragY = y;
    this.x[idx] = x;
    this.y[idx] = y;
    this.vx[idx] = 0;
    this.vy[idx] = 0;
    this.reheat(0.32);
  };

  ForceSimulation.prototype.releaseDrag = function () {
    this.dragIndex = -1;
  };

  ForceSimulation.prototype.step = function () {
    var n = this.count;
    if (n === 0) {
      this.alpha = 0;
      return false;
    }
    var alpha = this.alpha;
    var x = this.x;
    var y = this.y;
    var vx = this.vx;
    var vy = this.vy;
    var r = this.r;
    var pinned = this.pinned;
    var orbit = this.orbit;
    var charge = this.charge;
    var thetaSq = this.thetaSq;
    var dragIdx = this.dragIndex;

    // 1. Barnes-Hut Quadtree repulsion
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (var i = 0; i < n; i++) {
      var px = x[i], py = y[i];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    var span = Math.max(maxX - minX, maxY - minY, 120) + 60;
    var cx0 = (minX + maxX) * 0.5 - span * 0.5;
    var cy0 = (minY + maxY) * 0.5 - span * 0.5;
    var root = new QuadNode(cx0, cy0, span);
    _qtX = x;
    _qtY = y;
    for (var qi = 0; qi < n; qi++) {
      quadInsert(root, qi, x[qi], y[qi]);
    }

    var stack = [root];
    for (var ni = 0; ni < n; ni++) {
      if (pinned[ni] || ni === dragIdx) continue;
      var ix = x[ni];
      var iy = y[ni];
      var cStr = charge[ni] * alpha;
      var fx = 0;
      var fy = 0;
      stack.length = 1;
      stack[0] = root;
      while (stack.length > 0) {
        var node = stack.pop();
        if (node.mass === 0) continue;
        if (node.children === null && node.index === ni) continue;
        var dx = node.cx - ix;
        var dy = node.cy - iy;
        var distSq = dx * dx + dy * dy + 16;
        if (node.children === null || (node.size * node.size) < thetaSq * distSq) {
          var invDist = 1 / Math.sqrt(distSq);
          // cStr is negative => repels
          var mag = (cStr * node.mass) / distSq;
          if (mag < -18) mag = -18;
          fx += dx * invDist * mag;
          fy += dy * invDist * mag;
        } else {
          var ch = node.children;
          if (ch[0].mass > 0) stack.push(ch[0]);
          if (ch[1].mass > 0) stack.push(ch[1]);
          if (ch[2].mass > 0) stack.push(ch[2]);
          if (ch[3].mass > 0) stack.push(ch[3]);
        }
      }
      vx[ni] += fx;
      vy[ni] += fy;
    }

    // 2. Link spring attraction
    var edges = this.edges;
    for (var ei = 0; ei < edges.length; ei++) {
      var e = edges[ei];
      var s = e.s;
      var t = e.t;
      var ldx = x[t] - x[s];
      var ldy = y[t] - y[s];
      var ldist = Math.sqrt(ldx * ldx + ldy * ldy) || 0.001;
      var delta = (ldist - e.ideal) / ldist * e.strength * alpha;
      var lfx = ldx * delta;
      var lfy = ldy * delta;
      if (!pinned[s] && s !== dragIdx) {
        vx[s] += lfx;
        vy[s] += lfy;
      }
      if (!pinned[t] && t !== dragIdx) {
        vx[t] -= lfx;
        vy[t] -= lfy;
      }
    }

    // 3. Constellation radial orbital gravity
    var radialK = 0.042 * alpha;
    for (var ri = 0; ri < n; ri++) {
      if (pinned[ri] || ri === dragIdx) continue;
      var ox = x[ri];
      var oy = y[ri];
      var od = Math.sqrt(ox * ox + oy * oy) || 0.001;
      var targetR = orbit[ri];
      var pull = (targetR - od) * radialK / od;
      vx[ri] += ox * pull;
      vy[ri] += oy * pull;
    }

    // 4. Spatial collision avoidance (O(N) grid)
    var cellSize = 44;
    var grid = new Map();
    for (var gi = 0; gi < n; gi++) {
      var gx = Math.floor(x[gi] / cellSize);
      var gy = Math.floor(y[gi] / cellSize);
      var key = (gx + 4096) * 16384 + (gy + 4096);
      var bucket = grid.get(key);
      if (bucket) bucket.push(gi);
      else grid.set(key, [gi]);
    }
    grid.forEach(function (bucket, key) {
      var gx0 = Math.floor(key / 16384) - 4096;
      var gy0 = (key % 16384) - 4096;
      for (var bi = 0; bi < bucket.length; bi++) {
        var a = bucket[bi];
        for (var dxG = -1; dxG <= 1; dxG++) {
          for (var dyG = -1; dyG <= 1; dyG++) {
            var nKey = (gx0 + dxG + 4096) * 16384 + (gy0 + dyG + 4096);
            var nb = grid.get(nKey);
            if (!nb) continue;
            for (var bj = 0; bj < nb.length; bj++) {
              var b = nb[bj];
              if (b <= a) continue;
              var cdx = x[b] - x[a];
              var cdy = y[b] - y[a];
              var minSep = r[a] + r[b] + 9;
              var d2 = cdx * cdx + cdy * cdy;
              if (d2 >= minSep * minSep) continue;
              var dist = Math.sqrt(d2) || 0.01;
              var push = (minSep - dist) / dist * 0.42;
              var pfx = cdx * push;
              var pfy = cdy * push;
              if (!pinned[a] && a !== dragIdx) { x[a] -= pfx; y[a] -= pfy; }
              if (!pinned[b] && b !== dragIdx) { x[b] += pfx; y[b] += pfy; }
            }
          }
        }
      }
    });

    // 5. Integrate velocities with damping & clamp
    var decay = this.velocityDecay;
    var maxStep = 28;
    for (var vi = 0; vi < n; vi++) {
      if (vi === dragIdx) {
        x[vi] = this.dragX;
        y[vi] = this.dragY;
        vx[vi] = 0;
        vy[vi] = 0;
        continue;
      }
      if (pinned[vi]) {
        vx[vi] = 0;
        vy[vi] = 0;
        continue;
      }
      var nvx = vx[vi] * decay;
      var nvy = vy[vi] * decay;
      if (nvx > maxStep) nvx = maxStep;
      else if (nvx < -maxStep) nvx = -maxStep;
      if (nvy > maxStep) nvy = maxStep;
      else if (nvy < -maxStep) nvy = -maxStep;
      vx[vi] = nvx;
      vy[vi] = nvy;
      if (!isFinite(x[vi] + nvx)) { x[vi] = 0; vx[vi] = 0; }
      else x[vi] += nvx;
      if (!isFinite(y[vi] + nvy)) { y[vi] = 0; vy[vi] = 0; }
      else y[vi] += nvy;
    }

    this.alpha += (0 - this.alpha) * this.alphaDecay;
    if (this.alpha < this.alphaMin) {
      this.alpha = 0;
      return false;
    }
    return true;
  };

  ForceSimulation.prototype.packPositions = function () {
    var n = this.count;
    var out = new Float32Array(n * 2);
    for (var i = 0; i < n; i++) {
      out[i * 2] = this.x[i];
      out[i * 2 + 1] = this.y[i];
    }
    return out;
  };

  // =========================================================================
  // Web Worker entry
  // =========================================================================
  function bootForceWorker() {
    var sim = new ForceSimulation();
    var timer = null;
    var running = false;

    function stopLoop() {
      running = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    }

    function sendTick(done) {
      var pos = sim.packPositions();
      self.postMessage(
        { type: done ? 'settled' : 'tick', positions: pos, alpha: sim.alpha },
        [pos.buffer]
      );
    }

    function schedule() {
      if (!running) return;
      timer = setTimeout(function () {
        timer = null;
        if (!running) return;
        // Do 2 substeps when alpha is high for fast settling
        var steps = sim.alpha > 0.45 ? 2 : 1;
        var alive = true;
        for (var s = 0; s < steps; s++) {
          alive = sim.step();
          if (!alive) break;
        }
        sendTick(!alive);
        if (alive) schedule();
        else running = false;
      }, 16);
    }

    self.onmessage = function (ev) {
      var msg = ev.data || {};
      if (msg.type === 'init') {
        stopLoop();
        sim.init(msg.nodes || [], msg.edges || []);
        running = sim.count > 0;
        // Run brief warm-up so first frame is already nicely arranged
        for (var w = 0; w < (sim.count > 300 ? 6 : 16); w++) {
          if (!sim.step()) break;
        }
        sendTick(sim.alpha <= 0);
        if (sim.alpha > 0 && running) schedule();
      } else if (msg.type === 'drag') {
        sim.setDrag(msg.index, msg.x, msg.y);
        if (!running) {
          running = true;
          schedule();
        }
      } else if (msg.type === 'release') {
        sim.releaseDrag();
        sim.reheat(0.28);
        if (!running) {
          running = true;
          schedule();
        }
      } else if (msg.type === 'reheat') {
        sim.reheat(msg.alpha || 0.72);
        if (!running) {
          running = true;
          schedule();
        }
      } else if (msg.type === 'stop') {
        stopLoop();
      }
    };
  }

  if (IS_WORKER) {
    bootForceWorker();
    return;
  }

  // Expose internal engine in non-browser Node tests if requested
  var SCRIPT_URL = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) ||
    '/static/memory-graph.js';

  // =========================================================================
  // Mock dataset (companion-toned, covers 4 entity types + causal chains + spans)
  // =========================================================================
  function createMockMemories(personaName) {
    var now = Date.now();
    var H = 3600 * 1000;
    var D = 24 * H;
    var iso = function (msAgo) { return new Date(now - msAgo).toISOString(); };
    var p = personaName || '许霁宁';

    return [
      {
        id: 'mock-m01', file: 'mock-constellation.json',
        text: '下周三要去温州参加考试，考完当天坐高铁回来。',
        category: '日程', importance: 0.94, tags: ['温州', '考试', '高铁'], source: 'QQ 私聊',
        createdAt: iso(3 * H),
        entities: [
          { type: 'place', name: '温州' },
          { type: 'event', name: '考试' },
        ],
        causalTo: ['mock-m02', 'mock-m03'],
      },
      {
        id: 'mock-m02', file: 'mock-constellation.json',
        text: '为了准备温州考试，这周每天晚上都在图书馆刷题到十点。',
        category: '事件', importance: 0.86, tags: ['备考', '图书馆', '温州'], source: '桌面陪伴',
        createdAt: iso(9 * H),
        entities: [
          { type: 'place', name: '图书馆' },
          { type: 'place', name: '温州' },
          { type: 'event', name: '考试' },
        ],
        causalTo: ['mock-m04'],
      },
      {
        id: 'mock-m03', file: 'mock-constellation.json',
        text: '考完试打算和阿明一起去老街吃一碗热腾腾的猪脏粉庆祝。',
        category: '约定', importance: 0.82, tags: ['阿明', '老街', '庆祝'], source: 'QQ 私聊',
        createdAt: iso(14 * H),
        entities: [
          { type: 'person', name: '阿明' },
          { type: 'place', name: '老街' },
          { type: 'event', name: '考试' },
          { type: 'preference', name: '猪脏粉' },
        ],
      },
      {
        id: 'mock-m04', file: 'mock-constellation.json',
        text: '熬夜刷题之后容易肩颈酸，提醒早点放下平板做拉伸。',
        category: '习惯', importance: 0.78, tags: ['熬夜', '健康', '提醒'], source: '桌面陪伴',
        createdAt: iso(22 * H),
        entities: [
          { type: 'event', name: '熬夜刷题' },
        ],
        causalTo: ['mock-m05'],
      },
      {
        id: 'mock-m05', file: 'mock-constellation.json',
        text: '喜欢喝热拿铁，但是下午四点以后喝会失眠，晚上改喝温蜂蜜水。',
        category: '偏好', importance: 0.90, tags: ['咖啡', '拿铁', '失眠'], source: 'QQ 私聊',
        createdAt: iso(1.6 * D),
        entities: [
          { type: 'preference', name: '热拿铁' },
          { type: 'preference', name: '温蜂蜜水' },
        ],
      },
      {
        id: 'mock-m06', file: 'mock-constellation.json',
        text: '最喜欢的季节是晚秋，喜欢银杏叶铺满人行道的安静傍晚。',
        category: '偏好', importance: 0.72, tags: ['晚秋', '银杏', '散步'], source: '桌面陪伴',
        createdAt: iso(2.4 * D),
        entities: [
          { type: 'preference', name: '晚秋傍晚' },
        ],
      },
      {
        id: 'mock-m07', file: 'mock-constellation.json',
        text: '实验室网络又断了一下午，只好在咖啡馆用手机热点赶报告。',
        category: '事件', importance: 0.68, tags: ['实验室', '网络', '报告'], source: 'QQ 私聊',
        createdAt: iso(3.1 * D),
        entities: [
          { type: 'place', name: '实验室' },
          { type: 'place', name: '咖啡馆' },
          { type: 'event', name: '实验室断网' },
        ],
        causalTo: ['mock-m05'],
      },
      {
        id: 'mock-m08', file: 'mock-constellation.json',
        text: '和室友小林联机星露谷物语，夏天刚种下一整片蓝莓。',
        category: '共同经历', importance: 0.88, tags: ['小林', '星露谷', '联机'], source: '星露谷联机',
        createdAt: iso(4.2 * D),
        entities: [
          { type: 'person', name: '小林' },
          { type: 'event', name: '星露谷联机' },
          { type: 'preference', name: '星露谷物语' },
        ],
        causalTo: ['mock-m09'],
      },
      {
        id: 'mock-m09', file: 'mock-constellation.json',
        text: '在星露谷里最喜欢下雨天去海边钓鱼，还钓到过一只大章鱼。',
        category: '偏好', importance: 0.76, tags: ['星露谷', '钓鱼', '雨天'], source: '星露谷联机',
        createdAt: iso(4.8 * D),
        entities: [
          { type: 'event', name: '星露谷联机' },
          { type: 'place', name: '海边' },
          { type: 'preference', name: '雨天钓鱼' },
        ],
      },
      {
        id: 'mock-m10', file: 'mock-constellation.json',
        text: '说过讨厌香菜和太甜的奶茶，点饮料默认三分糖去冰。',
        category: '偏好', importance: 0.85, tags: ['饮食', '香菜', '三分糖'], source: 'QQ 私聊',
        createdAt: iso(5.9 * D),
        entities: [
          { type: 'preference', name: '不吃香菜' },
          { type: 'preference', name: '三分糖去冰' },
        ],
      },
      {
        id: 'mock-m11', file: 'mock-constellation.json',
        text: '周末陪妹妹去市图书馆借了几本推理小说，顺路买了刚出炉的蛋挞。',
        category: '事件', importance: 0.74, tags: ['妹妹', '图书馆', '推理小说'], source: '桌面陪伴',
        createdAt: iso(8.5 * D),
        entities: [
          { type: 'person', name: '妹妹' },
          { type: 'place', name: '图书馆' },
          { type: 'preference', name: '推理小说' },
        ],
      },
      {
        id: 'mock-m12', file: 'mock-constellation.json',
        text: '答应' + p + '下次听完演唱会回来第一时间分享歌单和现场照片。',
        category: '约定', importance: 0.89, tags: ['演唱会', '歌单', '约定'], source: 'QQ 私聊',
        createdAt: iso(10.2 * D),
        entities: [
          { type: 'event', name: '演唱会' },
          { type: 'preference', name: '后摇歌单' },
        ],
      },
      {
        id: 'mock-m13', file: 'mock-constellation.json',
        text: '晚上散步习惯戴降噪耳机听后摇纯音乐，觉得整个人都安静下来。',
        category: '偏好', importance: 0.70, tags: ['散步', '音乐', '后摇'], source: '桌面陪伴',
        createdAt: iso(12.4 * D),
        entities: [
          { type: 'preference', name: '后摇歌单' },
          { type: 'preference', name: '晚秋傍晚' },
        ],
      },
      {
        id: 'mock-m14', file: 'mock-constellation.json',
        text: '把家里的橘猫取名叫「团子」，它最爱趴在发热的笔记本键盘上睡觉。',
        category: '人物', importance: 0.91, tags: ['团子', '橘猫', '日常'], source: 'QQ 私聊',
        createdAt: iso(14.0 * D),
        entities: [
          { type: 'person', name: '团子（橘猫）' },
          { type: 'place', name: '书桌' },
        ],
        causalTo: ['mock-m15'],
      },
      {
        id: 'mock-m15', file: 'mock-constellation.json',
        text: '因为团子老踩键盘，特意在书桌旁边给它铺了一个软垫子。',
        category: '事件', importance: 0.66, tags: ['团子', '书桌', '键盘'], source: '桌面陪伴',
        createdAt: iso(15.2 * D),
        entities: [
          { type: 'person', name: '团子（橘猫）' },
          { type: 'place', name: '书桌' },
        ],
      },
      {
        id: 'mock-m16', file: 'mock-constellation.json',
        text: '导师周教授提醒论文初稿月底前要交，需要先把实验图表重新排版。',
        category: '事件', importance: 0.87, tags: ['周教授', '论文', '实验'], source: 'QQ 私聊',
        createdAt: iso(17.5 * D),
        entities: [
          { type: 'person', name: '周教授' },
          { type: 'place', name: '实验室' },
          { type: 'event', name: '论文初稿' },
        ],
        causalTo: ['mock-m07'],
      },
      {
        id: 'mock-m17', file: 'mock-constellation.json',
        text: '雨天喜欢听窗外的白噪音写代码，觉得效率比晴天更高。',
        category: '偏好', importance: 0.63, tags: ['雨天', '白噪音', '写代码'], source: '桌面陪伴',
        createdAt: iso(20.1 * D),
        entities: [
          { type: 'preference', name: '雨天钓鱼' },
          { type: 'place', name: '书桌' },
        ],
      },
      {
        id: 'mock-m18', file: 'mock-constellation.json',
        text: '去年夏天去过厦门鼓浪屿，在海边小店买了一张手绘明信片寄给自己。',
        category: '经历', importance: 0.77, tags: ['厦门', '海边', '明信片'], source: 'QQ 私聊',
        createdAt: iso(26.0 * D),
        entities: [
          { type: 'place', name: '厦门' },
          { type: 'place', name: '海边' },
          { type: 'event', name: '鼓浪屿旅行' },
        ],
      },
      {
        id: 'mock-m19', file: 'mock-constellation.json',
        text: '阿明生日在十二月，打算挑一本硬壳摄影集当生日礼物。',
        category: '日程', importance: 0.80, tags: ['阿明', '生日', '摄影'], source: 'QQ 私聊',
        createdAt: iso(29.0 * D),
        entities: [
          { type: 'person', name: '阿明' },
          { type: 'event', name: '阿明生日' },
        ],
      },
      {
        id: 'mock-m20', file: 'mock-constellation.json',
        text: '不太喜欢人群太吵的商场，周末更想待在阳台晒太阳看书。',
        category: '偏好', importance: 0.69, tags: ['安静', '阳台', '看书'], source: '桌面陪伴',
        createdAt: iso(36.0 * D),
        entities: [
          { type: 'preference', name: '安静看书' },
          { type: 'preference', name: '推理小说' },
        ],
      },
      {
        id: 'mock-m21', file: 'mock-constellation.json',
        text: '第一次和' + p + '聊起深夜失眠的事情，她说会一直在旁边陪着。',
        category: '共同经历', importance: 0.96, tags: ['初次深聊', '陪伴', '失眠'], source: '桌面陪伴',
        createdAt: iso(48.0 * D),
        entities: [
          { type: 'event', name: '初次深聊' },
        ],
      },
      {
        id: 'mock-m22', file: 'mock-constellation.json',
        text: '手机相册里专门建了「傍晚的天空」相册，经常在咖啡馆门口随手拍。',
        category: '习惯', importance: 0.62, tags: ['摄影', '傍晚', '咖啡馆'], source: 'QQ 私聊',
        createdAt: iso(55.0 * D),
        entities: [
          { type: 'place', name: '咖啡馆' },
          { type: 'preference', name: '晚秋傍晚' },
        ],
      },
      {
        id: 'mock-m23', file: 'mock-constellation.json',
        text: '冬天早上起不来时喜欢先喝一杯热拿铁醒神，再去实验室打卡。',
        category: '习惯', importance: 0.64, tags: ['热拿铁', '实验室', '早晨'], source: '桌面陪伴',
        createdAt: iso(62.0 * D),
        entities: [
          { type: 'preference', name: '热拿铁' },
          { type: 'place', name: '实验室' },
        ],
      },
      {
        id: 'mock-m24', file: 'mock-constellation.json',
        text: '和小林约好等论文初稿交完，找一个周末去海边看日出。',
        category: '约定', importance: 0.83, tags: ['小林', '论文', '海边'], source: 'QQ 私聊',
        createdAt: iso(70.0 * D),
        entities: [
          { type: 'person', name: '小林' },
          { type: 'place', name: '海边' },
          { type: 'event', name: '论文初稿' },
        ],
      },
    ];
  }

  // =========================================================================
  // Entity extraction & knowledge graph builder
  // =========================================================================
  var PLACE_WORDS = ['温州', '北京', '上海', '杭州', '深圳', '广州', '厦门', '成都', '南京', '苏州', '武汉', '西安', '图书馆', '实验室', '咖啡馆', '学校', '公司', '家里', '海边', '老街', '公园', '机场', '高铁站', '书桌', '阳台', '食堂', '宿舍', '商场', '鼓浪屿'];
  var EVENT_WORDS = ['考试', '面试', '会议', '答辩', '论文', '报告', '生日', '纪念日', '旅行', '出差', '聚会', '联机', '熬夜', '加班', '演唱会', '断网', '钓鱼', '散步', '搬家', '体检'];
  var PERSON_STOP = ['我们', '你们', '他们', '自己', '大家', '今天', '明天', '昨天', '因为', '所以', '但是', '然后', '可能', '应该', '喜欢', '讨厌', '知道', '觉得', '已经'];
  var CAUSAL_RE = /因为|所以|因此|导致|于是|为了|之后|考完|由于|既然|结果/;

  function extractTokens(text) {
    var clean = String(text || '').toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ').trim();
    var set = new Set();
    var parts = clean.split(/\s+/);
    for (var i = 0; i < parts.length; i++) {
      var tok = parts[i];
      if (!tok) continue;
      if (/^[a-z0-9]+$/.test(tok)) {
        if (tok.length >= 2) set.add(tok);
      } else {
        // CJK 2-grams
        if (tok.length === 1) continue;
        for (var j = 0; j < tok.length - 1; j++) {
          set.add(tok.slice(j, j + 2));
        }
      }
    }
    return set;
  }

  function extractEntities(entry) {
    var out = [];
    var seen = new Set();
    function push(type, name) {
      var n = String(name || '').trim().replace(/^[「『"']|[」』"']$/g, '');
      if (!n || n.length > 18) return;
      if (type === 'person' && PERSON_STOP.indexOf(n) !== -1) return;
      var k = type + ':' + n.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ type: type, name: n });
    }

    // 1. Explicit entities from structured data
    if (Array.isArray(entry.entities)) {
      for (var i = 0; i < entry.entities.length; i++) {
        var ent = entry.entities[i];
        if (!ent || !ent.name) continue;
        var t = ['person', 'place', 'event', 'preference'].indexOf(ent.type) !== -1 ? ent.type : 'event';
        push(t, ent.name);
      }
      if (out.length) return out;
    }

    var text = String(entry.text || '');
    var category = String(entry.category || '');
    var tags = Array.isArray(entry.tags) ? entry.tags : [];

    // 2. Category / factKey cues
    if (category.indexOf('偏好') !== -1 || category.indexOf('喜好') !== -1) {
      var prefMatch = text.match(/(?:喜欢|爱吃|爱喝|常去|讨厌|不爱)([^，。！？；,.!?]{2,8})/);
      if (prefMatch) push('preference', prefMatch[1]);
    }
    var prefRe = /(?:喜欢|最爱|讨厌|害怕|习惯喝|习惯吃)([^，。！？；,.!?]{2,7})/g;
    var pm;
    while ((pm = prefRe.exec(text)) !== null) {
      push('preference', pm[1]);
    }

    // 3. Place & Event dictionary matching
    for (var pi = 0; pi < PLACE_WORDS.length; pi++) {
      if (text.indexOf(PLACE_WORDS[pi]) !== -1) push('place', PLACE_WORDS[pi]);
    }
    for (var ei = 0; ei < EVENT_WORDS.length; ei++) {
      if (text.indexOf(EVENT_WORDS[ei]) !== -1) push('event', EVENT_WORDS[ei]);
    }

    // 4. Lightweight person regex (e.g. 和XX / 陪XX / 小X / 老X / X教授)
    var personRe = /(?:和|跟|陪|约)([\u4e00-\u9fa5]{2,3})(?:一起|去|吃|聊|看|玩|打)|((?:小|阿|老)[\u4e00-\u9fa5]{1,2})|([\u4e00-\u9fa5]{1,2}(?:教授|老师|妈妈|爸爸|妹妹|姐姐|哥哥|弟弟|室友|同事))/g;
    var rm;
    while ((rm = personRe.exec(text)) !== null) {
      var pname = rm[1] || rm[2] || rm[3];
      if (pname) push('person', pname);
    }

    // 5. Fallback to tags & factKey so real entries still form meaningful clusters
    for (var ti = 0; ti < tags.length; ti++) {
      var tg = String(tags[ti] || '').trim();
      if (!tg) continue;
      if (PLACE_WORDS.indexOf(tg) !== -1) push('place', tg);
      else if (EVENT_WORDS.indexOf(tg) !== -1) push('event', tg);
      else if (category.indexOf('偏好') !== -1) push('preference', tg);
      else if (category.indexOf('人') !== -1) push('person', tg);
      else push('event', tg);
    }
    if (entry.factKey && !out.length) {
      push('event', String(entry.factKey).replace(/[:._]/g, ' ').slice(0, 14));
    }
    return out;
  }

  function parseTimeMs(val) {
    if (!val) return 0;
    if (typeof val === 'number') return val < 1e11 ? val * 1000 : val;
    var d = Date.parse(String(val));
    return isNaN(d) ? 0 : d;
  }

  function normalizeImportance(val) {
    var num = Number(val);
    if (!isFinite(num)) return 0.55;
    if (num > 1 && num <= 10) return Math.max(0.1, Math.min(1, num / 10));
    if (num > 10 && num <= 100) return Math.max(0.1, Math.min(1, num / 100));
    return Math.max(0.1, Math.min(1, num));
  }

  function shortLabel(text, maxLen) {
    var s = String(text || '').replace(/\s+/g, ' ').trim();
    if (s.length <= maxLen) return s;
    return s.slice(0, maxLen) + '…';
  }

  function buildGraphData(rawEntries, personaName, annotations) {
    var anns = annotations || {};
    var entries = Array.isArray(rawEntries) ? rawEntries : [];
    var nodeMap = new Map();
    var nodes = [];
    var edges = [];
    var edgeSeen = new Set();

    function addNode(n) {
      if (nodeMap.has(n.id)) return nodeMap.get(n.id);
      nodeMap.set(n.id, n);
      nodes.push(n);
      return n;
    }

    function addEdge(sourceId, targetId, type, weight, label) {
      if (sourceId === targetId) return;
      var directed = type === 'causal';
      var key = directed
        ? type + ':' + sourceId + '>' + targetId
        : type + ':' + (sourceId < targetId ? sourceId + '|' + targetId : targetId + '|' + sourceId);
      if (edgeSeen.has(key)) return;
      edgeSeen.add(key);
      edges.push({
        source: sourceId,
        target: targetId,
        type: type,
        weight: weight || 1,
        label: label || EDGE_TYPE_META[type].label,
      });
    }

    // Center persona star
    var center = addNode({
      id: 'persona:center',
      type: 'persona',
      label: personaName || '许霁宁',
      fullText: (personaName || '许霁宁') + ' · 记忆星图中心',
      importance: 1.0,
      refCount: 0,
      pinned: true,
      radius: 26,
      ts: Date.now(),
    });

    var memNodes = [];
    var entMemMap = new Map();
    var tokenInverted = new Map();
    var memTokens = new Map();

    // 1. Add memory nodes + extracted entities + mention edges
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e) continue;
      var rawId = String(e.id || ('mem-' + i));
      var ann = anns[rawId] || {};
      var effText = ann.correctedText ? String(ann.correctedText) : String(e.text || '');
      var ts = parseTimeMs(e.createdAt || e.at);
      var imp = normalizeImportance(e.importance);
      var nid = 'mem:' + rawId;

      var mNode = addNode({
        id: nid,
        rawId: rawId,
        type: 'memory',
        label: shortLabel(effText, 9),
        fullText: effText,
        originalText: String(e.text || ''),
        category: String(e.category || '未分类'),
        importance: imp,
        tags: Array.isArray(e.tags) ? e.tags : [],
        source: String(e.source || ''),
        file: String(e.file || ''),
        factKey: e.factKey || '',
        createdAt: e.createdAt || e.at || '',
        ts: ts,
        confirmed: Boolean(ann.confirmed),
        corrected: Boolean(ann.correctedText && ann.correctedText !== String(e.text || '')),
        causalTo: Array.isArray(e.causalTo) ? e.causalTo : [],
        refCount: 0,
        radius: 8 + Math.round(imp * 9),
      });
      memNodes.push(mNode);

      // Extract entities using effective (possibly corrected) text
      var entSource = Object.assign({}, e, { text: effText });
      if (mNode.corrected) delete entSource.entities;
      var ents = extractEntities(entSource);
      for (var k = 0; k < ents.length; k++) {
        var ent = ents[k];
        var eid = 'ent:' + ent.type + ':' + ent.name.toLowerCase();
        var eNode = nodeMap.get(eid);
        if (!eNode) {
          eNode = addNode({
            id: eid,
            type: ent.type,
            label: ent.name,
            fullText: ent.name,
            importance: 0.45,
            refCount: 0,
            ts: ts,
            radius: 9,
          });
        }
        eNode.refCount++;
        if (ts > eNode.ts) eNode.ts = ts;
        mNode.refCount++;
        addEdge(nid, eid, 'mention', 1.0, '提及');
        var list = entMemMap.get(eid);
        if (list) list.push(nid);
        else entMemMap.set(eid, [nid]);
      }

      // Token inverted index for fast semantic similarity
      var toks = extractTokens(effText + ' ' + mNode.tags.join(' '));
      memTokens.set(nid, toks);
      toks.forEach(function (tok) {
        var arr = tokenInverted.get(tok);
        if (arr) arr.push(nid);
        else tokenInverted.set(tok, [nid]);
      });
    }

    // Update entity radii & importance by reference count
    var maxRef = 1;
    nodes.forEach(function (nd) {
      if (nd.type !== 'persona' && nd.type !== 'memory' && nd.refCount > maxRef) maxRef = nd.refCount;
    });
    nodes.forEach(function (nd) {
      if (nd.type === 'memory') {
        nd.radius = Math.max(7.5, Math.min(18, 7.5 + nd.importance * 7.5 + Math.min(3, nd.refCount * 0.6)));
      } else if (nd.type !== 'persona') {
        var ratio = nd.refCount / maxRef;
        nd.importance = Math.max(0.35, Math.min(0.95, 0.35 + ratio * 0.6));
        nd.radius = Math.max(8.5, Math.min(16.5, 8.5 + ratio * 8));
      }
    });

    // 2. Causal edges (explicit + heuristic)
    for (var ci = 0; ci < memNodes.length; ci++) {
      var mn = memNodes[ci];
      if (mn.causalTo && mn.causalTo.length) {
        for (var ct = 0; ct < mn.causalTo.length; ct++) {
          var targetId = 'mem:' + mn.causalTo[ct];
          if (nodeMap.has(targetId)) {
            addEdge(mn.id, targetId, 'causal', 1.15, '因果');
          }
        }
      }
    }
    // Heuristic causal links for real flat entries without explicit causalTo
    if (memNodes.length <= 250) {
      var sortedByTime = memNodes.slice().sort(function (a, b) { return a.ts - b.ts; });
      for (var hi = 1; hi < sortedByTime.length; hi++) {
        var cur = sortedByTime[hi];
        if (!CAUSAL_RE.test(cur.fullText)) continue;
        var curTok = memTokens.get(cur.id);
        for (var hj = hi - 1; hj >= Math.max(0, hi - 12); hj--) {
          var prev = sortedByTime[hj];
          if (prev.causalTo && prev.causalTo.indexOf(cur.rawId) !== -1) continue;
          var prevTok = memTokens.get(prev.id);
          var overlap = 0;
          curTok.forEach(function (t) { if (prevTok.has(t)) overlap++; });
          if (overlap >= 2) {
            addEdge(prev.id, cur.id, 'causal', 0.9, '因果');
            break;
          }
        }
      }
    }

    // 3. Semantic similarity edges via inverted index (Top-2 per memory, cosine >= 0.22)
    for (var si = 0; si < memNodes.length; si++) {
      var sm = memNodes[si];
      var sTok = memTokens.get(sm.id);
      if (!sTok || sTok.size < 2) continue;
      var counts = new Map();
      sTok.forEach(function (tok) {
        var posting = tokenInverted.get(tok);
        if (!posting || posting.length > 80) return;
        for (var pi = 0; pi < posting.length; pi++) {
          var otherId = posting[pi];
          if (otherId === sm.id) continue;
          counts.set(otherId, (counts.get(otherId) || 0) + 1);
        }
      });
      var cands = [];
      counts.forEach(function (shared, otherId) {
        if (shared < 2) return;
        var oTok = memTokens.get(otherId);
        var denom = Math.sqrt(sTok.size * oTok.size);
        var cosine = denom > 0 ? shared / denom : 0;
        if (cosine >= 0.16 || shared >= 3) {
          cands.push({ id: otherId, score: cosine });
        }
      });
      cands.sort(function (a, b) { return b.score - a.score; });
      for (var top = 0; top < Math.min(2, cands.length); top++) {
        addEdge(sm.id, cands[top].id, 'semantic', 0.7 + cands[top].score, '语义');
      }
    }

    // 4. Temporal adjacency edges (<= 48h apart, keep chain sparse)
    var chron = memNodes.filter(function (m) { return m.ts > 0; }).sort(function (a, b) { return b.ts - a.ts; });
    for (var ti = 0; ti < chron.length - 1; ti++) {
      var gap = Math.abs(chron[ti].ts - chron[ti + 1].ts);
      if (gap <= 48 * 3600 * 1000) {
        addEdge(chron[ti].id, chron[ti + 1].id, 'temporal', 0.65, '时间');
      }
    }

    // 5. Constellation core edges from persona center to highest importance memories & top entities
    var topMems = memNodes.slice().sort(function (a, b) { return b.importance - a.importance; }).slice(0, Math.min(8, memNodes.length));
    for (var km = 0; km < topMems.length; km++) {
      addEdge(center.id, topMems[km].id, 'core', 0.85, '星轨');
      center.refCount++;
    }
    var topEnts = nodes
      .filter(function (nd) { return nd.type !== 'persona' && nd.type !== 'memory'; })
      .sort(function (a, b) { return b.refCount - a.refCount; })
      .slice(0, 6);
    for (var ke = 0; ke < topEnts.length; ke++) {
      addEdge(center.id, topEnts[ke].id, 'core', 0.75, '星轨');
      center.refCount++;
    }

    return { nodes: nodes, edges: edges, memoryCount: memNodes.length };
  }

  function filterGraphData(graph, opts) {
    var allowedTypes = opts.nodeTypes || new Set(FILTER_NODE_TYPES);
    var allowedEdges = opts.edgeTypes || new Set(FILTER_EDGE_TYPES);
    var timeRange = opts.timeRange || 'all';
    var topN = Number(opts.topN) || 0;
    var now = Date.now();
    var cutoff = 0;
    if (timeRange === '24h') cutoff = now - 24 * 3600 * 1000;
    else if (timeRange === '7d') cutoff = now - 7 * 24 * 3600 * 1000;
    else if (timeRange === '30d') cutoff = now - 30 * 24 * 3600 * 1000;
    else if (timeRange === 'recent') cutoff = now - 3 * 24 * 3600 * 1000;

    // 1. Keep persona + matching memories
    var candidateNodes = [];
    for (var i = 0; i < graph.nodes.length; i++) {
      var nd = graph.nodes[i];
      if (nd.type === 'persona') {
        candidateNodes.push(nd);
        continue;
      }
      if (!allowedTypes.has(nd.type)) continue;
      if (cutoff > 0 && nd.type === 'memory' && nd.ts > 0 && nd.ts < cutoff) continue;
      if (cutoff > 0 && nd.type !== 'memory' && nd.ts > 0 && nd.ts < cutoff) continue;
      candidateNodes.push(nd);
    }

    // 2. Apply Top N (always keep persona:center)
    var keptSet = new Set();
    var keptNodes = [];
    var nonCenter = candidateNodes.filter(function (nd) { return nd.type !== 'persona'; });
    nonCenter.sort(function (a, b) {
      if (b.importance !== a.importance) return b.importance - a.importance;
      return (b.refCount || 0) - (a.refCount || 0);
    });
    var limit = topN > 0 ? Math.min(topN, nonCenter.length) : nonCenter.length;
    for (var j = 0; j < candidateNodes.length; j++) {
      if (candidateNodes[j].type === 'persona') {
        keptSet.add(candidateNodes[j].id);
        keptNodes.push(candidateNodes[j]);
      }
    }
    for (var k = 0; k < limit; k++) {
      keptSet.add(nonCenter[k].id);
      keptNodes.push(nonCenter[k]);
    }

    // 3. Keep edges whose endpoints remain & edge type allowed (always show core skeleton)
    var keptEdges = [];
    for (var ei = 0; ei < graph.edges.length; ei++) {
      var e = graph.edges[ei];
      if (!keptSet.has(e.source) || !keptSet.has(e.target)) continue;
      if (e.type !== 'core' && !allowedEdges.has(e.type)) continue;
      keptEdges.push(e);
    }

    return {
      nodes: keptNodes,
      edges: keptEdges,
      totalNodes: graph.nodes.length,
      truncated: limit < nonCenter.length,
    };
  }

  // Expose testable helpers if loaded in Node without DOM
  if (typeof window === 'undefined') {
    if (typeof globalThis !== 'undefined') {
      globalThis.__CB_MEMORY_GRAPH_TEST__ = {
        ForceSimulation: ForceSimulation,
        createMockMemories: createMockMemories,
        buildGraphData: buildGraphData,
        filterGraphData: filterGraphData,
        extractEntities: extractEntities,
      };
    }
    return;
  }

  // =========================================================================
  // Theme palette helper (derives cleanly from existing CSS theme)
  // =========================================================================
  function getThemeMode() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function getPalette() {
    var dark = getThemeMode() === 'dark';
    var cs = getComputedStyle(document.documentElement);
    var accent = (cs.getPropertyValue('--accent') || '#0e9f8a').trim();
    if (dark) {
      return {
        dark: true,
        bg: '#0e1117',
        bgGlow: 'rgba(16, 163, 127, 0.14)',
        orbit: 'rgba(148, 163, 184, 0.12)',
        stardust: 'rgba(226, 232, 240, 0.22)',
        label: '#e5e7eb',
        labelMuted: 'rgba(156, 163, 175, 0.85)',
        labelBg: 'rgba(16, 18, 22, 0.72)',
        accent: accent || '#10a37f',
        nodes: {
          persona: '#14b8a6',
          memory: '#2dd4bf',
          person: '#fbbf24',
          place: '#60a5fa',
          event: '#a78bfa',
          preference: '#fb7185',
        },
        edges: {
          core: 'rgba(45, 212, 191, 0.22)',
          mention: 'rgba(148, 163, 184, 0.34)',
          causal: 'rgba(251, 191, 36, 0.62)',
          semantic: 'rgba(167, 139, 250, 0.45)',
          temporal: 'rgba(96, 165, 250, 0.36)',
        },
        confirmedRing: '#34d399',
        correctedRing: '#fbbf24',
        nodeStroke: '#0e1117',
      };
    }
    return {
      dark: false,
      bg: '#f5f7f9',
      bgGlow: 'rgba(14, 159, 138, 0.09)',
      orbit: 'rgba(100, 116, 139, 0.14)',
      stardust: 'rgba(100, 116, 139, 0.16)',
      label: '#1a1d21',
      labelMuted: '#5b6370',
      labelBg: 'rgba(255, 255, 255, 0.84)',
      accent: accent || '#0e9f8a',
      nodes: {
        persona: '#0e9f8a',
        memory: '#0d9488',
        person: '#d97706',
        place: '#2563eb',
        event: '#7c3aed',
        preference: '#e11d48',
      },
      edges: {
        core: 'rgba(14, 159, 138, 0.22)',
        mention: 'rgba(100, 116, 139, 0.32)',
        causal: 'rgba(217, 119, 6, 0.62)',
        semantic: 'rgba(124, 58, 237, 0.44)',
        temporal: 'rgba(37, 99, 235, 0.34)',
      },
      confirmedRing: '#16a34a',
      correctedRing: '#d97706',
      nodeStroke: '#ffffff',
    };
  }

  // =========================================================================
  // CSS Injection (strictly uses styles.css CSS variables)
  // =========================================================================
  function injectStyles() {
    if (document.getElementById('cb-memory-graph-styles')) return;
    var style = document.createElement('style');
    style.id = 'cb-memory-graph-styles';
    style.textContent = [
      '#memory-card > .card-head { flex-wrap:nowrap; gap:12px; }',
      '#memory-card > .card-head .btn-row { display:flex; align-items:center; gap:8px; flex-wrap:nowrap; width:auto; margin-left:auto; }',
      '#memory-card[data-mg-view="graph"] #memory-search { display:none; }',
      '.mg-view-switch { display:inline-flex; align-items:center; flex:0 0 auto; }',
      '.mg-view-switch .seg-tab { display:inline-flex; align-items:center; gap:5px; padding:4px 10px; font-size:12px; white-space:nowrap; }',
      '.mg-view-switch .seg-tab .icon { width:13px; height:13px; }',
      '.mg-shell { display:flex; flex-direction:column; gap:8px; margin-top:2px; }',
      '#mg-shell .mg-toolbar { display:flex; flex-wrap:wrap; align-items:center; gap:6px; padding:7px 10px; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-sm); }',
      '#mg-shell .mg-chip-group { display:inline-flex; align-items:center; gap:4px; flex-wrap:nowrap; }',
      '#mg-shell .mg-group-label { font-size:11.5px; color:var(--muted); margin-right:1px; user-select:none; white-space:nowrap; }',
      '#mg-shell .mg-chip { display:inline-flex; align-items:center; gap:4px; height:26px; padding:0 8px; border-radius:999px; border:1px solid var(--border); background:var(--card); color:var(--text-2); font-size:11.5px; line-height:1; white-space:nowrap; cursor:pointer; transition:background-color 150ms ease, border-color 150ms ease, color 150ms ease; }',
      '#mg-shell .mg-chip:hover { background:var(--hover); border-color:var(--accent-border); }',
      '#mg-shell .mg-chip:active { background:var(--active); }',
      '#mg-shell .mg-chip.active { background:var(--accent-soft); border-color:var(--accent-border); color:var(--accent-strong); font-weight:500; }',
      '.mg-chip-dot { width:8px; height:8px; border-radius:999px; flex:0 0 auto; background:var(--muted); }',
      '.mg-chip-dot.t-memory { background:#0e9f8a; }',
      '.mg-chip-dot.t-person { background:#d97706; border-radius:2px; transform:rotate(45deg); width:7px; height:7px; }',
      '.mg-chip-dot.t-place { background:#2563eb; border-radius:2px; }',
      '.mg-chip-dot.t-event { background:#7c3aed; border-radius:2px; }',
      '.mg-chip-dot.t-preference { background:#e11d48; }',
      '.mg-divider { width:1px; height:16px; background:var(--border); margin:0 1px; flex:0 0 auto; }',
      '#mg-shell .mg-select { width:auto; min-width:86px; max-width:136px; flex:0 0 auto; height:26px; min-height:26px; padding:0 8px; border-radius:var(--radius-sm); border:1px solid var(--border); background:var(--card); color:var(--text); font-size:11.5px; line-height:26px; cursor:pointer; }',
      '#mg-shell .mg-select:hover { border-color:var(--accent-border); }',
      '.mg-source-tabs { display:inline-flex; padding:2px; border-radius:var(--radius-sm); border:1px solid var(--border); background:var(--card-2); flex:0 0 auto; }',
      '.mg-source-btn { height:22px; padding:0 8px; border:0; border-radius:6px; background:transparent; color:var(--muted); font-size:11.5px; line-height:1; white-space:nowrap; cursor:pointer; transition:background-color 150ms ease, color 150ms ease; }',
      '.mg-source-btn:hover { color:var(--text); }',
      '.mg-source-btn.active { background:var(--card); color:var(--text); font-weight:600; box-shadow:0 1px 2px rgba(0,0,0,0.08); }',
      '#mg-shell .mg-search-wrap { position:relative; display:inline-flex; align-items:center; flex:1 1 180px; max-width:260px; min-width:140px; }',
      '#mg-shell .mg-search-wrap .icon { position:absolute; left:8px; width:13px; height:13px; color:var(--muted); pointer-events:none; z-index:1; }',
      '#mg-shell .mg-search-input { width:100%; height:26px; min-height:26px; padding:0 8px 0 26px; border-radius:var(--radius-sm); border:1px solid var(--border); background:var(--card); color:var(--text); font-size:12px; line-height:24px; }',
      '#mg-shell .mg-search-input:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }',
      '.mg-search-dd { position:absolute; top:30px; left:0; right:0; z-index:25; max-height:220px; overflow-y:auto; background:var(--card); border:1px solid var(--border); border-radius:var(--radius-sm); box-shadow:var(--shadow); padding:4px; }',
      '.mg-search-opt { display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%; padding:6px 8px; border:0; border-radius:6px; background:transparent; color:var(--text); font-size:12px; text-align:left; cursor:pointer; }',
      '.mg-search-opt:hover, .mg-search-opt:focus-visible { background:var(--hover); }',
      '.mg-search-opt-tag { font-size:11px; color:var(--muted); flex:0 0 auto; }',
      '.mg-stage { position:relative; width:100%; height:clamp(430px, calc(100vh - 355px), 540px); border-radius:var(--radius); border:1px solid var(--border); overflow:hidden; background:var(--surface); }',
      '.mg-canvas { display:block; width:100%; height:100%; cursor:grab; }',
      '.mg-canvas:active { cursor:grabbing; }',
      '.mg-canvas:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }',
      '.mg-hud-top { position:absolute; top:10px; left:12px; display:flex; align-items:center; gap:8px; pointer-events:none; z-index:5; }',
      '.mg-stat-pill { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; background:var(--card); border:1px solid var(--border); color:var(--text-2); font-size:11.5px; font-variant-numeric:tabular-nums; opacity:0.92; }',
      '.mg-stat-dot { width:6px; height:6px; border-radius:999px; background:var(--accent); }',
      '.mg-stat-dot.mock { background:var(--warn); }',
      '.mg-hud-bottom { position:absolute; bottom:10px; left:12px; display:flex; align-items:center; gap:6px; z-index:5; }',
      '.mg-tool-btn { display:inline-flex; align-items:center; justify-content:center; gap:4px; height:30px; min-width:30px; padding:0 9px; border-radius:var(--radius-sm); border:1px solid var(--border); background:var(--card); color:var(--text-2); font-size:12px; cursor:pointer; transition:background-color 150ms ease, border-color 150ms ease, color 150ms ease; }',
      '.mg-tool-btn:hover { background:var(--hover); color:var(--text); border-color:var(--accent-border); }',
      '.mg-tool-btn:active { background:var(--active); }',
      '.mg-tool-btn:disabled { opacity:0.45; cursor:default; }',
      '.mg-tool-btn .icon { width:14px; height:14px; }',
      '.mg-legend { position:absolute; bottom:10px; right:12px; display:flex; flex-wrap:wrap; align-items:center; gap:10px; padding:5px 10px; border-radius:var(--radius-sm); background:var(--card); border:1px solid var(--border); font-size:11px; color:var(--muted); pointer-events:none; z-index:4; opacity:0.92; transition:right 200ms cubic-bezier(0.22, 1, 0.36, 1); }',
      '.mg-stage.drawer-open .mg-legend { right:360px; }',
      '.mg-legend-item { display:inline-flex; align-items:center; gap:4px; }',
      '.mg-legend-line { display:inline-block; width:14px; height:0; border-top:2px solid var(--muted); }',
      '.mg-legend-line.causal { border-top-color:#d97706; }',
      '.mg-legend-line.semantic { border-top-style:dashed; border-top-color:#7c3aed; }',
      '.mg-legend-line.temporal { border-top-style:dotted; border-top-color:#2563eb; }',
      '.mg-tooltip { position:absolute; z-index:12; max-width:260px; padding:8px 10px; border-radius:var(--radius-sm); background:var(--tip-bg); color:var(--tip-text); font-size:12px; line-height:1.45; pointer-events:none; box-shadow:var(--shadow); opacity:0; transition:opacity 120ms ease; }',
      '.mg-tooltip.show { opacity:1; }',
      '.mg-tooltip-title { font-weight:600; margin-bottom:3px; overflow-wrap:anywhere; }',
      '.mg-tooltip-meta { font-size:11px; opacity:0.82; display:flex; gap:8px; flex-wrap:wrap; font-variant-numeric:tabular-nums; }',
      '.mg-empty-card { position:absolute; top:50%; left:50%; transform:translate(-50%, 62px); z-index:8; display:flex; flex-direction:column; align-items:center; gap:8px; padding:16px 22px; max-width:360px; text-align:center; border-radius:var(--radius); border:1px solid var(--border); background:var(--card); box-shadow:var(--shadow); }',
      '.mg-empty-title { font-size:13.5px; font-weight:600; color:var(--text); }',
      '.mg-empty-desc { font-size:12px; color:var(--muted); line-height:1.5; }',
      '.mg-empty-actions { display:flex; gap:8px; margin-top:4px; }',
      '.mg-drawer { position:absolute; top:0; right:0; bottom:0; width:348px; max-width:92%; z-index:20; display:flex; flex-direction:column; background:var(--card); border-left:1px solid var(--border); box-shadow:var(--shadow); transform:translateX(100%); transition:transform 200ms cubic-bezier(0.22, 1, 0.36, 1); pointer-events:none; }',
      '.mg-drawer.open { transform:translateX(0); pointer-events:auto; }',
      '.mg-drawer-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:12px 14px; border-bottom:1px solid var(--border-soft); flex:0 0 auto; }',
      '.mg-drawer-badges { display:flex; align-items:center; gap:6px; flex-wrap:wrap; min-width:0; }',
      '.mg-drawer-body { flex:1 1 auto; min-height:0; overflow-y:auto; padding:14px; display:flex; flex-direction:column; gap:12px; }',
      '.mg-detail-text { font-size:13.5px; line-height:1.6; color:var(--text); overflow-wrap:anywhere; background:var(--surface); border:1px solid var(--border-soft); border-radius:var(--radius-sm); padding:10px 12px; }',
      '.mg-detail-orig { font-size:11.5px; color:var(--muted); line-height:1.45; border-left:2px solid var(--border); padding-left:8px; overflow-wrap:anywhere; }',
      '.mg-kv-list { display:flex; flex-direction:column; gap:6px; font-size:12px; }',
      '.mg-kv { display:flex; justify-content:space-between; gap:10px; color:var(--text-2); }',
      '.mg-kv > span:first-child { color:var(--muted); flex:0 0 auto; }',
      '.mg-kv > span:last-child { text-align:right; overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }',
      '.mg-imp-bar { height:6px; border-radius:999px; background:var(--card-2); overflow:hidden; margin-top:4px; }',
      '.mg-imp-fill { height:100%; border-radius:999px; background:var(--accent); transition:width 180ms ease; }',
      '.mg-section-title { font-size:12px; font-weight:600; color:var(--text-2); margin-bottom:2px; }',
      '.mg-rel-list { display:flex; flex-direction:column; gap:5px; }',
      '.mg-rel-item { display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%; padding:6px 9px; border-radius:var(--radius-sm); border:1px solid var(--border-soft); background:var(--surface); color:var(--text); font-size:12px; text-align:left; cursor:pointer; transition:background-color 140ms ease, border-color 140ms ease; }',
      '.mg-rel-item:hover { background:var(--hover); border-color:var(--accent-border); }',
      '.mg-rel-text { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',
      '.mg-rel-kind { font-size:11px; color:var(--muted); flex:0 0 auto; }',
      '.mg-edit-area { width:100%; min-height:84px; padding:8px 10px; border-radius:var(--radius-sm); border:1px solid var(--border); background:var(--bg); color:var(--text); font-size:12.5px; line-height:1.5; resize:vertical; }',
      '.mg-field-err { font-size:11.5px; color:var(--bad-text); background:var(--bad-bg); border:1px solid var(--bad-border); border-radius:6px; padding:5px 8px; }',
      '.mg-del-confirm { padding:10px; border-radius:var(--radius-sm); border:1px solid var(--bad-border); background:var(--bad-bg); display:flex; flex-direction:column; gap:8px; font-size:12px; color:var(--bad-text); }',
      '.mg-drawer-foot { flex:0 0 auto; padding:10px 14px; border-top:1px solid var(--border-soft); background:var(--card); display:flex; align-items:center; gap:8px; flex-wrap:wrap; }',
      '.mg-drawer-foot .spacer { flex:1 1 auto; }',
      '.mg-sync-badge { display:inline-flex; align-items:center; padding:1px 6px; border-radius:999px; font-size:11px; font-weight:500; margin-left:6px; vertical-align:middle; }',
      '.mg-sync-badge.confirmed { background:var(--ok-bg); color:var(--ok-text); border:1px solid var(--ok-border); }',
      '.mg-sync-badge.corrected { background:var(--warn-bg); color:var(--warn-text); border:1px solid var(--warn-border); }',
      '@media (prefers-reduced-motion: reduce) {',
      '  .mg-drawer, .mg-tooltip, .mg-chip, .mg-tool-btn, .mg-imp-fill { transition:none !important; }',
      '}',
    ].join('\n');
    document.head.appendChild(style);
  }

  // =========================================================================
  // Utility helpers
  // =========================================================================
  function esc(val) {
    return String(val == null ? '' : val).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtDate(val) {
    if (!val) return '未知时间';
    var d = new Date(val);
    if (isNaN(d.getTime())) return String(val);
    return d.toLocaleString('zh-CN', { hour12: false });
  }

  function getControlToken() {
    var meta = document.querySelector('meta[name="control-token"]');
    return meta ? (meta.getAttribute('content') || '') : '';
  }

  function apiFetch(path, opts) {
    opts = opts || {};
    var headers = { 'X-Control-Token': getControlToken() };
    var init = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(path, init).then(function (resp) {
      return resp.json().catch(function () { return null; }).then(function (data) {
        if (!resp.ok) {
          var msg = (data && data.error && data.error.message) || ('HTTP ' + resp.status);
          throw new Error(msg);
        }
        return data;
      });
    });
  }

  function showToast(msg, tone) {
    var box = document.getElementById('toasts');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'toast ' + (tone || '');
    var span = document.createElement('span');
    span.textContent = msg;
    el.appendChild(span);
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', '关闭提示');
    close.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-close"></use></svg>';
    close.addEventListener('click', function () { el.remove(); });
    el.appendChild(close);
    box.appendChild(el);
    if (tone !== 'bad') setTimeout(function () { el.remove(); }, 4200);
  }

  var _annotationSaveTimer = null;
  var _annotationPendingPayload = null;

  function sanitizeAnnotationEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    var clean = {};
    if (typeof entry.confirmed === 'boolean') clean.confirmed = entry.confirmed;
    if (typeof entry.correctedText === 'string') {
      clean.correctedText = entry.correctedText.slice(0, 500);
    }
    if (typeof entry.updatedAt === 'number' && isFinite(entry.updatedAt)) {
      clean.updatedAt = entry.updatedAt;
    }
    return clean;
  }

  function sanitizeAnnotationsMap(obj) {
    var out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (typeof k !== 'string' || !k.trim() || k.length > 128) continue;
      var clean = sanitizeAnnotationEntry(obj[k]);
      if (clean) out[k] = clean;
      if (Object.keys(out).length >= 5000) break;
    }
    return out;
  }

  function annotationsEqual(a, b) {
    var aKeys = Object.keys(a || {}).sort();
    var bKeys = Object.keys(b || {}).sort();
    if (aKeys.length !== bKeys.length) return false;
    for (var i = 0; i < aKeys.length; i++) {
      var k = aKeys[i];
      if (k !== bKeys[i]) return false;
      var av = a[k] || {};
      var bv = b[k] || {};
      if (av.confirmed !== bv.confirmed ||
          av.correctedText !== bv.correctedText ||
          av.updatedAt !== bv.updatedAt) {
        return false;
      }
    }
    return true;
  }

  function mergeAnnotations(localMap, remoteMap) {
    var local = sanitizeAnnotationsMap(localMap);
    var remote = sanitizeAnnotationsMap(remoteMap);
    var merged = {};
    var seen = Object.create(null);
    var allKeys = Object.keys(remote).concat(Object.keys(local));
    for (var i = 0; i < allKeys.length; i++) {
      var k = allKeys[i];
      if (seen[k]) continue;
      seen[k] = true;
      var l = local[k];
      var r = remote[k];
      if (l && !r) {
        merged[k] = l;
      } else if (r && !l) {
        merged[k] = r;
      } else if (l && r) {
        var lt = typeof l.updatedAt === 'number' ? l.updatedAt : 0;
        var rt = typeof r.updatedAt === 'number' ? r.updatedAt : 0;
        merged[k] = lt > rt ? l : r;
      }
    }
    return merged;
  }

  function loadAnnotations() {
    try {
      var raw = localStorage.getItem(ANNOTATION_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function writeAnnotationsLocal(obj) {
    try {
      localStorage.setItem(ANNOTATION_KEY, JSON.stringify(obj || {}));
    } catch (e) { /* ignore quota */ }
  }

  function postAnnotationsToBackend(obj) {
    var payload = sanitizeAnnotationsMap(obj);
    return apiFetch('/api/data/memory/annotations', {
      method: 'POST',
      body: { annotations: payload },
    }).catch(function () {
      showToast('后端保存失败，仅保存在本机浏览器', 'bad');
    });
  }

  function saveAnnotations(obj) {
    var snapshot = sanitizeAnnotationsMap(obj);
    writeAnnotationsLocal(snapshot);
    _annotationPendingPayload = snapshot;
    if (_annotationSaveTimer) clearTimeout(_annotationSaveTimer);
    _annotationSaveTimer = setTimeout(function () {
      _annotationSaveTimer = null;
      var toSend = _annotationPendingPayload;
      _annotationPendingPayload = null;
      if (toSend) postAnnotationsToBackend(toSend);
    }, 350);
  }

  function prefersReducedMotion() {
    try {
      return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (e) {
      return false;
    }
  }

  // Inline SVG icons (no emoji)
  var SVG_ICON = {
    list: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
    graph: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><circle cx="5" cy="6" r="2"/><circle cx="19" cy="7" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/><path d="M6.6 7.3 9.7 10M17.3 8.1l-3 2.1M7.6 16.7l2.5-2.6M16.5 16.6l-2.4-2.5"/></svg>',
    search: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    center: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>',
    plus: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    minus: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>',
    refresh: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.4"/><path d="M20 4v7h-7"/></svg>',
    close: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    check: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    edit: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
    trash: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M7 7l1 13h8l1-13"/></svg>',
  };

  // =========================================================================
  // Main UI Controller
  // =========================================================================
  function bootMainUI() {
    var memoryCard = document.getElementById('memory-card');
    var listEl = document.getElementById('data-memory-list');
    var cardHead = memoryCard ? memoryCard.querySelector('.card-head') : null;
    if (!memoryCard || !listEl || !cardHead) return;
    if (memoryCard.dataset.mgMounted === '1') return;
    memoryCard.dataset.mgMounted = '1';

    injectStyles();

    var urlParams = new URLSearchParams(window.location.search || '');
    var startView = (urlParams.get('memoryView') === 'graph' || window.location.hash === '#memory-graph')
      ? 'graph'
      : (localStorage.getItem(GRAPH_VIEW_PREF_KEY) === 'graph' ? 'graph' : 'list');
    var forceMock = urlParams.get('graphMock') === '1';

    var st = {
      view: startView,
      source: forceMock ? 'mock' : 'real', // 'real' | 'mock'
      personaName: '许霁宁',
      realEntries: [],
      mockEntries: [],
      realLoaded: false,
      loading: false,
      loadError: '',
      annotations: loadAnnotations(),
      nodeTypes: new Set(FILTER_NODE_TYPES),
      edgeTypes: new Set(FILTER_EDGE_TYPES),
      timeRange: 'all',
      topN: 80,
      search: '',
      graph: { nodes: [], edges: [], memoryCount: 0 },
      filtered: { nodes: [], edges: [], totalNodes: 0, truncated: false },
      nodeIndex: new Map(), // id -> array index in filtered.nodes
      adjMap: new Map(), // id -> Set(neighbor ids)
      positions: new Float32Array(0),
      alpha: 0,
      worker: null,
      workerFailed: false,
      fallbackSim: null,
      fallbackTimer: null,
      hoveredId: null,
      selectedId: null,
      focusIndex: -1,
      editingId: null,
      editError: '',
      confirmDeleteId: null,
      deleting: false,
      // Camera
      camX: 0,
      camY: 0,
      camZoom: 1,
      animCam: null,
      pulseId: null,
      pulseUntil: 0,
      // Dragging
      dragMode: null, // null | 'pan' | 'node'
      dragNodeIdx: -1,
      dragStartX: 0,
      dragStartY: 0,
      dragMoved: false,
      camStartX: 0,
      camStartY: 0,
      // Spatial grid for fast hit testing
      spatialGrid: new Map(),
      cellSize: 48,
      // Render state
      rafId: null,
      needsDraw: true,
      width: 900,
      height: 540,
      dpr: Math.min(window.devicePixelRatio || 1, 2),
      palette: getPalette(),
      stars: [],
      lastListHtmlSig: '',
      refreshingFromList: false,
    };

    // Deterministic decorative stardust coordinates in normalized [-1, 1] space
    for (var si = 0; si < 72; si++) {
      var seed1 = Math.sin(si * 12.9898) * 43758.5453;
      var seed2 = Math.sin(si * 78.233) * 43758.5453;
      st.stars.push({
        x: (seed1 - Math.floor(seed1)) * 2 - 1,
        y: (seed2 - Math.floor(seed2)) * 2 - 1,
        r: 0.7 + (si % 3) * 0.45,
      });
    }

    // --------------------------------------------------------- Mount DOM
    var btnRow = cardHead.querySelector('.btn-row') || cardHead;
    var viewSwitch = document.createElement('div');
    viewSwitch.className = 'seg-tabs mg-view-switch';
    viewSwitch.setAttribute('role', 'tablist');
    viewSwitch.setAttribute('aria-label', '长期记忆视图切换');
    viewSwitch.innerHTML =
      '<button type="button" class="seg-tab" role="tab" data-mg-view="list" aria-selected="true">' + SVG_ICON.list + '<span>列表</span></button>' +
      '<button type="button" class="seg-tab" role="tab" data-mg-view="graph" aria-selected="false">' + SVG_ICON.graph + '<span>星图</span></button>';
    btnRow.insertBefore(viewSwitch, btnRow.firstChild);

    var shell = document.createElement('div');
    shell.className = 'mg-shell hidden';
    shell.id = 'mg-shell';
    shell.innerHTML =
      '<div class="mg-toolbar" role="region" aria-label="记忆星图筛选栏">' +
        '<div class="mg-source-tabs" role="group" aria-label="数据源">' +
          '<button type="button" class="mg-source-btn" data-mg-source="real">真实记忆</button>' +
          '<button type="button" class="mg-source-btn" data-mg-source="mock">示例星图</button>' +
        '</div>' +
        '<span class="mg-divider" aria-hidden="true"></span>' +
        '<div class="mg-chip-group" role="group" aria-label="节点类型筛选">' +
          '<span class="mg-group-label">类型</span>' +
          FILTER_NODE_TYPES.map(function (t) {
            return '<button type="button" class="mg-chip active" data-mg-node-type="' + t + '" aria-pressed="true">' +
              '<span class="mg-chip-dot t-' + t + '" aria-hidden="true"></span>' +
              '<span>' + NODE_TYPE_META[t].label + '</span></button>';
          }).join('') +
        '</div>' +
        '<span class="mg-divider" aria-hidden="true"></span>' +
        '<div class="mg-chip-group" role="group" aria-label="关系边筛选">' +
          '<span class="mg-group-label">边</span>' +
          FILTER_EDGE_TYPES.map(function (t) {
            return '<button type="button" class="mg-chip active" data-mg-edge-type="' + t + '" aria-pressed="true">' +
              '<span>' + EDGE_TYPE_META[t].label + '</span></button>';
          }).join('') +
        '</div>' +
        '<span class="mg-divider" aria-hidden="true"></span>' +
        '<label class="sr-only" for="mg-time-select">时间范围</label>' +
        '<select id="mg-time-select" class="mg-select" aria-label="时间范围">' +
          '<option value="all">全部时间</option>' +
          '<option value="24h">近 24 小时</option>' +
          '<option value="recent">最近新增（3天）</option>' +
          '<option value="7d">近 7 天</option>' +
          '<option value="30d">近 30 天</option>' +
        '</select>' +
        '<label class="sr-only" for="mg-topn-select">节点上限</label>' +
        '<select id="mg-topn-select" class="mg-select" aria-label="重要度显示上限">' +
          '<option value="40">Top 40</option>' +
          '<option value="80" selected>Top 80</option>' +
          '<option value="200">Top 200</option>' +
          '<option value="0">全部节点</option>' +
        '</select>' +
        '<div class="mg-search-wrap">' +
          SVG_ICON.search +
          '<label class="sr-only" for="mg-search-input">搜索并定位节点</label>' +
          '<input type="text" id="mg-search-input" class="mg-search-input" placeholder="定位记忆或实体…" autocomplete="off">' +
          '<div class="mg-search-dd hidden" id="mg-search-dd" role="listbox" aria-label="匹配节点"></div>' +
        '</div>' +
      '</div>' +
      '<div class="mg-stage" id="mg-stage">' +
        '<canvas class="mg-canvas" id="mg-canvas" tabindex="0" role="img" aria-label="记忆星图画布，可使用方向键切换节点，回车查看详情"></canvas>' +
        '<div class="mg-hud-top">' +
          '<div class="mg-stat-pill" id="mg-stat-pill"><span class="mg-stat-dot" id="mg-stat-dot"></span><span id="mg-stat-text">准备中…</span></div>' +
        '</div>' +
        '<div class="mg-hud-bottom">' +
          '<button type="button" class="mg-tool-btn" id="mg-zoom-in" title="放大 (+)" aria-label="放大">' + SVG_ICON.plus + '</button>' +
          '<button type="button" class="mg-tool-btn" id="mg-zoom-out" title="缩小 (-)" aria-label="缩小">' + SVG_ICON.minus + '</button>' +
          '<button type="button" class="mg-tool-btn" id="mg-center-btn" title="居中并复位视图 (0)" aria-label="居中视图">' + SVG_ICON.center + '<span>居中</span></button>' +
          '<button type="button" class="mg-tool-btn" id="mg-reheat-btn" title="重新计算星图布局" aria-label="重新布局">' + SVG_ICON.refresh + '<span>重排</span></button>' +
        '</div>' +
        '<div class="mg-legend" aria-hidden="true">' +
          '<span class="mg-legend-item"><span class="mg-legend-line"></span>提及</span>' +
          '<span class="mg-legend-item"><span class="mg-legend-line causal"></span>因果</span>' +
          '<span class="mg-legend-item"><span class="mg-legend-line semantic"></span>语义</span>' +
          '<span class="mg-legend-item"><span class="mg-legend-line temporal"></span>时间</span>' +
        '</div>' +
        '<div class="mg-tooltip" id="mg-tooltip" role="tooltip"></div>' +
        '<div class="mg-empty-card hidden" id="mg-empty-card">' +
          '<div class="mg-empty-title" id="mg-empty-title">还没有可绘制的长期记忆</div>' +
          '<div class="mg-empty-desc" id="mg-empty-desc">等她说出并记住第一件事，这里会自动生长出以她为中心的星图。也可以先加载示例星图体验交互。</div>' +
          '<div class="mg-empty-actions">' +
            '<button type="button" class="btn primary sm" id="mg-load-mock-btn">加载示例星图</button>' +
            '<button type="button" class="btn ghost sm" id="mg-retry-real-btn">刷新记忆</button>' +
          '</div>' +
        '</div>' +
        '<aside class="mg-drawer" id="mg-drawer" aria-label="节点详情" aria-hidden="true">' +
          '<div class="mg-drawer-head">' +
            '<div class="mg-drawer-badges" id="mg-drawer-badges"></div>' +
            '<button type="button" class="btn ghost icon-btn" id="mg-drawer-close" aria-label="关闭详情抽屉">' + SVG_ICON.close + '</button>' +
          '</div>' +
          '<div class="mg-drawer-body" id="mg-drawer-body"></div>' +
          '<div class="mg-drawer-foot" id="mg-drawer-foot"></div>' +
        '</aside>' +
      '</div>';

    listEl.parentNode.insertBefore(shell, listEl);

    var stageEl = document.getElementById('mg-stage');
    var canvas = document.getElementById('mg-canvas');
    var ctx = canvas.getContext('2d');
    var tooltipEl = document.getElementById('mg-tooltip');
    var statDotEl = document.getElementById('mg-stat-dot');
    var statTextEl = document.getElementById('mg-stat-text');
    var emptyCardEl = document.getElementById('mg-empty-card');
    var emptyTitleEl = document.getElementById('mg-empty-title');
    var emptyDescEl = document.getElementById('mg-empty-desc');
    var drawerEl = document.getElementById('mg-drawer');
    var drawerBadgesEl = document.getElementById('mg-drawer-badges');
    var drawerBodyEl = document.getElementById('mg-drawer-body');
    var drawerFootEl = document.getElementById('mg-drawer-foot');
    var searchInput = document.getElementById('mg-search-input');
    var searchDd = document.getElementById('mg-search-dd');
    var mainSearchInput = document.getElementById('memory-search');

    // --------------------------------------------------------- Worker management
    function stopFallbackLoop() {
      if (st.fallbackTimer !== null) {
        clearTimeout(st.fallbackTimer);
        st.fallbackTimer = null;
      }
    }

    function ensureWorker() {
      if (st.worker || st.workerFailed || typeof Worker === 'undefined') return st.worker;
      try {
        var w = new Worker(SCRIPT_URL);
        w.onmessage = function (ev) {
          var msg = ev.data || {};
          if (msg.type === 'tick' || msg.type === 'settled') {
            if (msg.positions && msg.positions.length === st.filtered.nodes.length * 2) {
              st.positions = msg.positions;
              st.alpha = msg.alpha || 0;
              rebuildSpatialGrid();
              requestDraw();
              if (msg.type === 'settled') updateStatPill();
            }
          }
        };
        w.onerror = function () {
          st.workerFailed = true;
          try { w.terminate(); } catch (e) { /* ignore */ }
          st.worker = null;
          startFallbackLayout();
        };
        st.worker = w;
      } catch (err) {
        st.workerFailed = true;
        st.worker = null;
      }
      return st.worker;
    }

    function startFallbackLayout() {
      stopFallbackLoop();
      var sim = new ForceSimulation();
      sim.init(st.filtered.nodes, toIndexedEdges());
      st.fallbackSim = sim;
      for (var w = 0; w < (sim.count > 300 ? 4 : 14); w++) {
        if (!sim.step()) break;
      }
      st.positions = sim.packPositions();
      st.alpha = sim.alpha;
      rebuildSpatialGrid();
      requestDraw();
      function tick() {
        if (!st.fallbackSim) return;
        var alive = st.fallbackSim.step();
        st.positions = st.fallbackSim.packPositions();
        st.alpha = st.fallbackSim.alpha;
        rebuildSpatialGrid();
        requestDraw();
        if (alive) st.fallbackTimer = setTimeout(tick, 18);
        else { st.fallbackTimer = null; updateStatPill(); }
      }
      if (sim.alpha > 0) st.fallbackTimer = setTimeout(tick, 18);
    }

    function toIndexedEdges() {
      var arr = [];
      for (var i = 0; i < st.filtered.edges.length; i++) {
        var e = st.filtered.edges[i];
        var si = st.nodeIndex.get(e.source);
        var ti = st.nodeIndex.get(e.target);
        if (si !== undefined && ti !== undefined) {
          arr.push({ s: si, t: ti, type: e.type, weight: e.weight });
        }
      }
      return arr;
    }

    function runLayout() {
      var nodes = st.filtered.nodes.map(function (nd) {
        return {
          type: nd.type,
          importance: nd.importance,
          radius: nd.radius,
          pinned: Boolean(nd.pinned),
        };
      });
      var edges = toIndexedEdges();
      var w = ensureWorker();
      if (w) {
        stopFallbackLoop();
        w.postMessage({ type: 'init', nodes: nodes, edges: edges });
      } else {
        startFallbackLayout();
      }
    }

    function reheatLayout() {
      if (st.worker) {
        st.worker.postMessage({ type: 'reheat', alpha: 0.78 });
      } else if (st.fallbackSim) {
        st.fallbackSim.reheat(0.78);
        if (st.fallbackTimer === null) {
          var stepFn = function () {
            if (!st.fallbackSim) return;
            var alive = st.fallbackSim.step();
            st.positions = st.fallbackSim.packPositions();
            st.alpha = st.fallbackSim.alpha;
            rebuildSpatialGrid();
            requestDraw();
            if (alive) st.fallbackTimer = setTimeout(stepFn, 18);
            else st.fallbackTimer = null;
          };
          st.fallbackTimer = setTimeout(stepFn, 18);
        }
      }
      updateStatPill();
    }

    // --------------------------------------------------------- Rebuild graph
    function getActiveEntries() {
      if (st.source === 'mock') {
        if (!st.mockEntries.length) st.mockEntries = createMockMemories(st.personaName);
        return st.mockEntries;
      }
      return st.realEntries;
    }

    function rebuildGraph(keepSelection) {
      var entries = getActiveEntries();
      st.graph = buildGraphData(entries, st.personaName, st.annotations);
      st.filtered = filterGraphData(st.graph, {
        nodeTypes: st.nodeTypes,
        edgeTypes: st.edgeTypes,
        timeRange: st.timeRange,
        topN: st.topN,
      });

      st.nodeIndex = new Map();
      st.adjMap = new Map();
      for (var i = 0; i < st.filtered.nodes.length; i++) {
        var nd = st.filtered.nodes[i];
        st.nodeIndex.set(nd.id, i);
        st.adjMap.set(nd.id, new Set());
      }
      for (var j = 0; j < st.filtered.edges.length; j++) {
        var e = st.filtered.edges[j];
        var sSet = st.adjMap.get(e.source);
        var tSet = st.adjMap.get(e.target);
        if (sSet) sSet.add(e.target);
        if (tSet) tSet.add(e.source);
      }

      if (!keepSelection || (st.selectedId && !st.nodeIndex.has(st.selectedId))) {
        st.selectedId = null;
        st.editingId = null;
        st.confirmDeleteId = null;
        renderDrawer();
      } else if (st.selectedId) {
        renderDrawer();
      }

      updateEmptyState();
      updateStatPill();
      updateSourceButtons();
      // Gently zoom out slightly for denser constellations so outer rings sit comfortably inside stage
      if (!keepSelection) {
        var cnt = st.filtered.nodes.length;
        st.camX = 0;
        st.camY = 0;
        st.camZoom = cnt > 45 ? 0.68 : (cnt > 22 ? 0.78 : 0.92);
      }
      runLayout();
      if (st.source === 'real') decorateListRows();
    }

    function updateEmptyState() {
      var isEmptyReal = st.source === 'real' && st.realEntries.length === 0;
      if (!isEmptyReal) {
        emptyCardEl.classList.add('hidden');
        return;
      }
      if (st.loadError) {
        emptyTitleEl.textContent = '记忆数据读取失败';
        emptyDescEl.textContent = st.loadError + '。你可以重试刷新，或先加载示例星图体验。';
      } else {
        emptyTitleEl.textContent = '还没有可绘制的长期记忆';
        emptyDescEl.textContent = '当前人格尚未沉淀长期记忆。你可以先加载示例星图体验关系布局与交互。';
      }
      emptyCardEl.classList.remove('hidden');
    }

    function updateStatPill() {
      var modeLabel = st.source === 'mock' ? '示例星图' : '真实记忆';
      statDotEl.classList.toggle('mock', st.source === 'mock');
      var memCount = st.filtered.nodes.filter(function (n) { return n.type === 'memory'; }).length;
      var entCount = st.filtered.nodes.filter(function (n) { return n.type !== 'persona' && n.type !== 'memory'; }).length;
      var trunc = st.filtered.truncated ? '（已按重要度裁剪）' : '';
      var layoutTag = st.alpha > 0.02 ? ' · 排布中' : '';
      var engTag = st.worker ? '' : ' · 降级';
      statTextEl.textContent = modeLabel + ' · ' + memCount + ' 记忆 · ' + entCount + ' 实体 · ' + st.filtered.edges.length + ' 边' + trunc + layoutTag + engTag;
    }

    function updateSourceButtons() {
      shell.querySelectorAll('[data-mg-source]').forEach(function (btn) {
        var active = btn.dataset.mgSource === st.source;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }

    // --------------------------------------------------------- Fetch real data
    function fetchRealData(silent) {
      if (st.loading) return Promise.resolve();
      st.loading = true;
      st.loadError = '';
      var pData = apiFetch('/api/data').catch(function (err) {
        st.loadError = err.message || '接口连接失败';
        return null;
      });
      var pOv = apiFetch('/api/overview').catch(function () { return null; });
      return Promise.all([pData, pOv]).then(function (results) {
        var data = results[0];
        var ov = results[1];
        if (ov && ov.persona) {
          st.personaName = ov.persona.activeName || ov.persona.name || st.personaName;
        }
        if (data && data.memory && Array.isArray(data.memory.entries)) {
          st.realEntries = data.memory.entries.slice();
          st.realLoaded = true;
        }
        if (st.source === 'real' || !st.realLoaded) {
          if (st.view === 'graph') rebuildGraph(true);
        }
        decorateListRows();
        if (!silent && st.loadError && st.source === 'real') {
          showToast('记忆读取失败：' + st.loadError, 'bad');
        }
      }).finally(function () {
        st.loading = false;
      });
    }

    // --------------------------------------------------------- Spatial grid & hit testing
    function rebuildSpatialGrid() {
      var grid = st.spatialGrid;
      grid.clear();
      var pos = st.positions;
      var cs = st.cellSize;
      var nodes = st.filtered.nodes;
      for (var i = 0; i < nodes.length; i++) {
        var wx = pos[i * 2];
        var wy = pos[i * 2 + 1];
        if (!isFinite(wx) || !isFinite(wy)) continue;
        var gx = Math.floor(wx / cs);
        var gy = Math.floor(wy / cs);
        var key = gx + ',' + gy;
        var arr = grid.get(key);
        if (arr) arr.push(i);
        else grid.set(key, [i]);
      }
    }

    function screenToWorld(sx, sy) {
      return {
        x: (sx - st.width * 0.5) / st.camZoom + st.camX,
        y: (sy - st.height * 0.5) / st.camZoom + st.camY,
      };
    }

    function worldToScreen(wx, wy) {
      return {
        x: (wx - st.camX) * st.camZoom + st.width * 0.5,
        y: (wy - st.camY) * st.camZoom + st.height * 0.5,
      };
    }

    function hitTest(sx, sy) {
      var w = screenToWorld(sx, sy);
      var cs = st.cellSize;
      var gx = Math.floor(w.x / cs);
      var gy = Math.floor(w.y / cs);
      var nodes = st.filtered.nodes;
      var pos = st.positions;
      var bestIdx = -1;
      var bestDist = Infinity;
      var pad = 6 / Math.max(0.5, st.camZoom);

      for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          var arr = st.spatialGrid.get((gx + dx) + ',' + (gy + dy));
          if (!arr) continue;
          for (var i = 0; i < arr.length; i++) {
            var idx = arr[i];
            var nd = nodes[idx];
            var ndx = w.x - pos[idx * 2];
            var ndy = w.y - pos[idx * 2 + 1];
            var hitR = (nd.radius || 10) + pad;
            var d2 = ndx * ndx + ndy * ndy;
            if (d2 <= hitR * hitR && d2 < bestDist) {
              bestDist = d2;
              bestIdx = idx;
            }
          }
        }
      }
      return bestIdx;
    }

    // --------------------------------------------------------- Canvas sizing & drawing
    function resizeCanvas() {
      var rect = stageEl.getBoundingClientRect();
      var w = Math.max(240, Math.round(rect.width));
      var h = Math.max(320, Math.round(rect.height));
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        st.width = w;
        st.height = h;
        st.dpr = dpr;
        st.needsDraw = true;
      }
    }

    function requestDraw() {
      st.needsDraw = true;
      if (st.rafId === null && st.view === 'graph') {
        st.rafId = requestAnimationFrame(drawFrame);
      }
    }

    function drawNodeShape(type, x, y, r) {
      ctx.beginPath();
      if (type === 'persona') {
        // 4-point star emblem
        for (var i = 0; i < 8; i++) {
          var rad = (i % 2 === 0) ? r : r * 0.44;
          var ang = (i * Math.PI) / 4 - Math.PI / 2;
          var px = x + Math.cos(ang) * rad;
          var py = y + Math.sin(ang) * rad;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      } else if (type === 'person') {
        // Rounded diamond
        ctx.moveTo(x, y - r * 1.12);
        ctx.lineTo(x + r * 1.05, y);
        ctx.lineTo(x, y + r * 1.12);
        ctx.lineTo(x - r * 1.05, y);
        ctx.closePath();
      } else if (type === 'place') {
        // Hexagon
        for (var h = 0; h < 6; h++) {
          var ha = (h * Math.PI) / 3 - Math.PI / 6;
          var hx = x + Math.cos(ha) * r * 1.05;
          var hy = y + Math.sin(ha) * r * 1.05;
          if (h === 0) ctx.moveTo(hx, hy);
          else ctx.lineTo(hx, hy);
        }
        ctx.closePath();
      } else if (type === 'event') {
        // Rounded square
        var s = r * 1.72;
        var rr = Math.max(3, r * 0.42);
        var sx = x - s * 0.5;
        var sy = y - s * 0.5;
        ctx.moveTo(sx + rr, sy);
        ctx.arcTo(sx + s, sy, sx + s, sy + s, rr);
        ctx.arcTo(sx + s, sy + s, sx, sy + s, rr);
        ctx.arcTo(sx, sy + s, sx, sy, rr);
        ctx.arcTo(sx, sy, sx + s, sy, rr);
        ctx.closePath();
      } else if (type === 'preference') {
        // Double-lobe heart dot
        ctx.arc(x - r * 0.34, y - r * 0.12, r * 0.62, 0, Math.PI * 2);
        ctx.arc(x + r * 0.34, y - r * 0.12, r * 0.62, 0, Math.PI * 2);
        ctx.moveTo(x - r * 0.88, y + r * 0.08);
        ctx.lineTo(x, y + r * 1.05);
        ctx.lineTo(x + r * 0.88, y + r * 0.08);
        ctx.closePath();
      } else {
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
    }

    function drawFrame() {
      st.rafId = null;
      if (st.view !== 'graph') return;
      resizeCanvas();

      // Animate camera smoothly (used by search focus & center button)
      var now = performance.now();
      var keepAnimating = false;
      if (st.animCam) {
        var ac = st.animCam;
        var t = prefersReducedMotion() ? 1 : Math.min(1, (now - ac.t0) / ac.dur);
        var ease = 1 - Math.pow(1 - t, 3);
        st.camX = ac.sx + (ac.tx - ac.sx) * ease;
        st.camY = ac.sy + (ac.ty - ac.sy) * ease;
        st.camZoom = ac.sz + (ac.tz - ac.sz) * ease;
        if (t >= 1) st.animCam = null;
        else keepAnimating = true;
      }
      if (st.pulseId && now < st.pulseUntil && !prefersReducedMotion()) {
        keepAnimating = true;
      }

      var w = st.width;
      var h = st.height;
      var dpr = st.dpr;
      var pal = st.palette;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Background
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, w, h);

      // Subtle radial constellation glow around persona center
      var cScreen = worldToScreen(0, 0);
      var glowR = Math.max(220, 340 * st.camZoom);
      var grad = ctx.createRadialGradient(cScreen.x, cScreen.y, 10, cScreen.x, cScreen.y, glowR);
      grad.addColorStop(0, pal.bgGlow);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Background stardust
      ctx.fillStyle = pal.stardust;
      for (var sd = 0; sd < st.stars.length; sd++) {
        var sr = st.stars[sd];
        var sdx = (sr.x * 0.5 + 0.5) * w;
        var sdy = (sr.y * 0.5 + 0.5) * h;
        ctx.beginPath();
        ctx.arc(sdx, sdy, sr.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // World transform
      ctx.save();
      ctx.translate(w * 0.5, h * 0.5);
      ctx.scale(st.camZoom, st.camZoom);
      ctx.translate(-st.camX, -st.camY);

      // Concentric constellation orbit rings centered on (0,0)
      ctx.strokeStyle = pal.orbit;
      ctx.lineWidth = 1 / st.camZoom;
      ctx.setLineDash([4 / st.camZoom, 6 / st.camZoom]);
      [135, 225, 315].forEach(function (rr) {
        ctx.beginPath();
        ctx.arc(0, 0, rr, 0, Math.PI * 2);
        ctx.stroke();
      });
      ctx.setLineDash([]);

      // Active highlight set (hover takes precedence over selected for preview)
      var activeId = st.hoveredId || st.selectedId;
      var activeNeighbors = activeId ? (st.adjMap.get(activeId) || new Set()) : null;
      var nodes = st.filtered.nodes;
      var edges = st.filtered.edges;
      var pos = st.positions;
      var nodeIdx = st.nodeIndex;

      // Draw edges
      for (var ei = 0; ei < edges.length; ei++) {
        var e = edges[ei];
        var si = nodeIdx.get(e.source);
        var ti = nodeIdx.get(e.target);
        if (si === undefined || ti === undefined || si * 2 + 1 >= pos.length || ti * 2 + 1 >= pos.length) continue;
        var x1 = pos[si * 2], y1 = pos[si * 2 + 1];
        var x2 = pos[ti * 2], y2 = pos[ti * 2 + 1];

        var isHot = activeId && (e.source === activeId || e.target === activeId);
        var alpha = activeId ? (isHot ? 0.95 : 0.1) : 1.0;

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = pal.edges[e.type] || pal.edges.mention;
        ctx.lineWidth = (isHot ? 2.1 : (e.type === 'causal' ? 1.55 : (e.type === 'core' ? 1.0 : 1.15))) / Math.sqrt(Math.max(0.5, st.camZoom));

        if (e.type === 'semantic') ctx.setLineDash([5 / st.camZoom, 4 / st.camZoom]);
        else if (e.type === 'temporal') ctx.setLineDash([2 / st.camZoom, 4 / st.camZoom]);

        ctx.beginPath();
        if (e.type === 'core') {
          var mx = (x1 + x2) * 0.5 + (y2 - y1) * 0.08;
          var my = (y1 + y2) * 0.5 - (x2 - x1) * 0.08;
          ctx.moveTo(x1, y1);
          ctx.quadraticCurveTo(mx, my, x2, y2);
        } else {
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Arrowhead for directed causal edges
        if (e.type === 'causal') {
          var tn = nodes[ti];
          var angle = Math.atan2(y2 - y1, x2 - x1);
          var tipDist = (tn.radius || 10) + 3;
          var ax = x2 - Math.cos(angle) * tipDist;
          var ay = y2 - Math.sin(angle) * tipDist;
          var arrowLen = 6.5 / Math.sqrt(Math.max(0.6, st.camZoom));
          ctx.fillStyle = pal.edges.causal;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(ax - Math.cos(angle - 0.45) * arrowLen, ay - Math.sin(angle - 0.45) * arrowLen);
          ctx.lineTo(ax - Math.cos(angle + 0.45) * arrowLen, ay - Math.sin(angle + 0.45) * arrowLen);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // Draw nodes
      var showAllLabels = nodes.length <= 45 || st.camZoom >= 1.15;
      for (var ni = 0; ni < nodes.length; ni++) {
        if (ni * 2 + 1 >= pos.length) continue;
        var nd = nodes[ni];
        var nx = pos[ni * 2];
        var ny = pos[ni * 2 + 1];
        var nr = nd.radius || 10;
        var isCenter = nd.type === 'persona';
        var isSel = nd.id === st.selectedId;
        var isHov = nd.id === st.hoveredId;
        var isNbr = activeNeighbors && activeNeighbors.has(nd.id);
        var isDim = activeId && !isSel && !isHov && !isNbr && nd.id !== activeId;

        ctx.save();
        ctx.globalAlpha = isDim ? 0.16 : 1.0;

        // Persona center halo
        if (isCenter) {
          ctx.beginPath();
          ctx.arc(nx, ny, nr + 10, 0, Math.PI * 2);
          ctx.fillStyle = pal.bgGlow;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(nx, ny, nr + 5, 0, Math.PI * 2);
          ctx.strokeStyle = pal.accent;
          ctx.globalAlpha = isDim ? 0.18 : 0.38;
          ctx.lineWidth = 1.6 / st.camZoom;
          ctx.stroke();
          ctx.globalAlpha = isDim ? 0.16 : 1.0;
        }

        // Pulse ring after search jump
        if (st.pulseId === nd.id && now < st.pulseUntil && !prefersReducedMotion()) {
          var prog = 1 - (st.pulseUntil - now) / 1400;
          ctx.beginPath();
          ctx.arc(nx, ny, nr + 6 + prog * 26, 0, Math.PI * 2);
          ctx.strokeStyle = pal.accent;
          ctx.globalAlpha = (1 - prog) * 0.85;
          ctx.lineWidth = 2.5 / st.camZoom;
          ctx.stroke();
          ctx.globalAlpha = 1.0;
        }

        // Confirmed / corrected outer ring
        if (nd.confirmed) {
          ctx.beginPath();
          ctx.arc(nx, ny, nr + 4, 0, Math.PI * 2);
          ctx.strokeStyle = pal.confirmedRing;
          ctx.lineWidth = 2 / st.camZoom;
          ctx.stroke();
        } else if (nd.corrected) {
          ctx.beginPath();
          ctx.arc(nx, ny, nr + 4, 0, Math.PI * 2);
          ctx.strokeStyle = pal.correctedRing;
          ctx.lineWidth = 1.8 / st.camZoom;
          ctx.setLineDash([3 / st.camZoom, 3 / st.camZoom]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Selected / hovered halo
        if (isSel || isHov) {
          ctx.beginPath();
          ctx.arc(nx, ny, nr + 6, 0, Math.PI * 2);
          ctx.strokeStyle = pal.accent;
          ctx.lineWidth = 2.2 / st.camZoom;
          ctx.stroke();
        }

        // Node body
        drawNodeShape(nd.type, nx, ny, nr);
        ctx.fillStyle = pal.nodes[nd.type] || pal.accent;
        ctx.fill();
        ctx.strokeStyle = pal.nodeStroke;
        ctx.lineWidth = 1.6 / st.camZoom;
        ctx.stroke();

        // Crisp label rendering
        var drawLabel = isCenter || isSel || isHov || isNbr || nd.type !== 'memory' || showAllLabels || nd.importance >= 0.84;
        if (drawLabel && !isDim) {
          var fontSize = (isCenter ? 13.5 : (nd.type === 'memory' ? 11.5 : 12)) / Math.pow(Math.max(0.7, st.camZoom), 0.25);
          ctx.font = (isCenter || isSel || isHov ? '600 ' : '500 ') + fontSize.toFixed(1) + 'px "Segoe UI", "Microsoft YaHei UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          var ly = ny + nr + (isCenter ? 8 : 5);
          var tw = ctx.measureText(nd.label).width;
          ctx.fillStyle = pal.labelBg;
          ctx.fillRect(nx - tw * 0.5 - 4, ly - 1, tw + 8, fontSize + 4);
          ctx.fillStyle = isCenter || isSel || isHov ? pal.label : pal.labelMuted;
          ctx.fillText(nd.label, nx, ly + 1);
        }

        ctx.restore();
      }

      ctx.restore();
      ctx.restore();

      st.needsDraw = false;
      if (keepAnimating) requestDraw();
    }

    function focusNode(id, openDrawer) {
      var idx = st.nodeIndex.get(id);
      if (idx === undefined) return;
      var wx = st.positions[idx * 2] || 0;
      var wy = st.positions[idx * 2 + 1] || 0;
      var zoomTarget = st.filtered.nodes.length > 45 ? 0.72 : (st.filtered.nodes.length > 22 ? 0.82 : 0.95);
      st.animCam = {
        sx: st.camX, sy: st.camY, sz: st.camZoom,
        tx: wx + (openDrawer ? 130 / Math.max(0.6, zoomTarget) : 0),
        ty: wy,
        tz: Math.max(st.camZoom, zoomTarget, 0.95),
        t0: performance.now(),
        dur: 420,
      };
      st.pulseId = id;
      st.pulseUntil = performance.now() + 1400;
      if (openDrawer) {
        st.selectedId = id;
        st.focusIndex = idx;
        st.editingId = null;
        st.confirmDeleteId = null;
        renderDrawer();
      }
      requestDraw();
    }

    function resetCamera() {
      st.animCam = {
        sx: st.camX, sy: st.camY, sz: st.camZoom,
        tx: 0, ty: 0, tz: 1.0,
        t0: performance.now(),
        dur: 340,
      };
      requestDraw();
    }

    // --------------------------------------------------------- Tooltip
    function updateTooltip(sx, sy, idx) {
      if (idx < 0 || idx >= st.filtered.nodes.length || st.dragMode) {
        tooltipEl.classList.remove('show');
        return;
      }
      var nd = st.filtered.nodes[idx];
      var nbrs = st.adjMap.get(nd.id);
      var meta = NODE_TYPE_META[nd.type] || { label: nd.type };
      var impPct = Math.round((nd.importance || 0) * 100);
      tooltipEl.innerHTML =
        '<div class="mg-tooltip-title">' + esc(shortLabel(nd.fullText || nd.label, 52)) + '</div>' +
        '<div class="mg-tooltip-meta">' +
          '<span>' + esc(meta.label) + '</span>' +
          (nd.type === 'memory' ? '<span>重要度 ' + impPct + '%</span>' : '') +
          '<span>关联 ' + (nbrs ? nbrs.size : 0) + '</span>' +
          (nd.confirmed ? '<span>已确认</span>' : '') +
          (nd.corrected ? '<span>已纠正</span>' : '') +
        '</div>';
      var left = sx + 14;
      var top = sy + 14;
      if (left + 260 > st.width) left = Math.max(8, sx - 270);
      if (top + 88 > st.height) top = Math.max(8, sy - 86);
      tooltipEl.style.left = left + 'px';
      tooltipEl.style.top = top + 'px';
      tooltipEl.classList.add('show');
    }

    // --------------------------------------------------------- Detail drawer
    function getRelatedList(id) {
      var list = [];
      for (var i = 0; i < st.filtered.edges.length; i++) {
        var e = st.filtered.edges[i];
        var otherId = null;
        var dirLabel = (EDGE_TYPE_META[e.type] && EDGE_TYPE_META[e.type].label) || e.type;
        if (e.source === id) {
          otherId = e.target;
          if (e.type === 'causal') dirLabel = '导致';
        } else if (e.target === id) {
          otherId = e.source;
          if (e.type === 'causal') dirLabel = '源于';
        }
        if (!otherId) continue;
        var oi = st.nodeIndex.get(otherId);
        if (oi === undefined) continue;
        list.push({ node: st.filtered.nodes[oi], kind: dirLabel });
      }
      return list;
    }

    function renderDrawer() {
      if (!st.selectedId) {
        drawerEl.classList.remove('open');
        drawerEl.setAttribute('aria-hidden', 'true');
        stageEl.classList.remove('drawer-open');
        return;
      }
      var idx = st.nodeIndex.get(st.selectedId);
      if (idx === undefined) {
        drawerEl.classList.remove('open');
        drawerEl.setAttribute('aria-hidden', 'true');
        stageEl.classList.remove('drawer-open');
        return;
      }
      var nd = st.filtered.nodes[idx];
      var meta = NODE_TYPE_META[nd.type] || { label: nd.type };
      var related = getRelatedList(nd.id);

      var badges = '<span class="chip grey">' + esc(meta.label) + '</span>';
      if (nd.type === 'memory') {
        if (nd.category) badges += '<span class="chip info">' + esc(nd.category) + '</span>';
        if (nd.confirmed) badges += '<span class="chip green">已确认</span>';
        if (nd.corrected) badges += '<span class="chip warn">已纠正</span>';
      }
      drawerBadgesEl.innerHTML = badges;

      var bodyHtml = '';
      var footHtml = '';

      if (nd.type === 'persona') {
        var memCount = st.graph.nodes.filter(function (n) { return n.type === 'memory'; }).length;
        var confCount = st.graph.nodes.filter(function (n) { return n.confirmed; }).length;
        var corrCount = st.graph.nodes.filter(function (n) { return n.corrected; }).length;
        var entCounts = { person: 0, place: 0, event: 0, preference: 0 };
        st.graph.nodes.forEach(function (n) {
          if (entCounts[n.type] !== undefined) entCounts[n.type]++;
        });
        bodyHtml =
          '<div class="mg-detail-text"><strong>' + esc(nd.label) + '</strong><br>所有记忆、人物、地点、事件与偏好围绕中心展开，构成专属记忆星图。</div>' +
          '<div class="mg-kv-list">' +
            '<div class="mg-kv"><span>记忆条目</span><span>' + memCount + ' 条</span></div>' +
            '<div class="mg-kv"><span>已确认 / 已纠正</span><span>' + confCount + ' / ' + corrCount + '</span></div>' +
            '<div class="mg-kv"><span>人物 / 地点</span><span>' + entCounts.person + ' / ' + entCounts.place + '</span></div>' +
            '<div class="mg-kv"><span>事件 / 偏好</span><span>' + entCounts.event + ' / ' + entCounts.preference + '</span></div>' +
          '</div>' +
          '<div class="mg-section-title">核心连接 (' + related.length + ')</div>' +
          '<div class="mg-rel-list">' +
            related.slice(0, 12).map(function (r) {
              return '<button type="button" class="mg-rel-item" data-mg-jump="' + esc(r.node.id) + '">' +
                '<span class="mg-rel-text">' + esc(r.node.label) + '</span>' +
                '<span class="mg-rel-kind">' + esc(NODE_TYPE_META[r.node.type].label) + '</span></button>';
            }).join('') +
          '</div>';
      } else if (nd.type === 'memory') {
        var impPct = Math.round((nd.importance || 0) * 100);
        if (st.editingId === nd.id) {
          bodyHtml =
            '<div class="mg-section-title">纠正记忆内容</div>' +
            '<textarea id="mg-edit-textarea" class="mg-edit-area" maxlength="500" aria-label="纠正记忆内容">' + esc(nd.fullText) + '</textarea>' +
            (st.editError ? '<div class="mg-field-err" role="alert">' + esc(st.editError) + '</div>' : '') +
            '<div class="muted small">保存后将实时重新抽取实体与关联边，并同步至列表视图。</div>';
          footHtml =
            (nd.corrected ? '<button type="button" class="btn ghost sm" id="mg-edit-restore">还原原文</button>' : '') +
            '<span class="spacer"></span>' +
            '<button type="button" class="btn ghost sm" id="mg-edit-cancel">取消</button>' +
            '<button type="button" class="btn primary sm" id="mg-edit-save">保存纠正</button>';
        } else {
          bodyHtml =
            '<div class="mg-detail-text">' + esc(nd.fullText) + '</div>' +
            (nd.corrected ? '<div class="mg-detail-orig">原文：' + esc(nd.originalText) + '</div>' : '') +
            '<div>' +
              '<div class="mg-kv"><span>重要度</span><span>' + impPct + '%</span></div>' +
              '<div class="mg-imp-bar"><div class="mg-imp-fill" style="width:' + impPct + '%"></div></div>' +
            '</div>' +
            '<div class="mg-kv-list">' +
              '<div class="mg-kv"><span>记录时间</span><span class="mono">' + esc(fmtDate(nd.createdAt)) + '</span></div>' +
              (nd.source ? '<div class="mg-kv"><span>来源对话</span><span>' + esc(nd.source) + '</span></div>' : '') +
              (nd.tags && nd.tags.length ? '<div class="mg-kv"><span>标签</span><span>' + esc(nd.tags.join(' · ')) + '</span></div>' : '') +
              (nd.file ? '<div class="mg-kv"><span>所属文件</span><span class="mono">' + esc(nd.file) + '</span></div>' : '') +
            '</div>';

          if (st.confirmDeleteId === nd.id) {
            bodyHtml +=
              '<div class="mg-del-confirm" role="alert">' +
                '<div>' + (st.source === 'mock' ? '确定从示例星图中移除这条记忆？' : '确定删除这条长期记忆？后端会在删除前自动备份。') + '</div>' +
                '<div class="btn-row">' +
                  '<button type="button" class="btn ghost sm" id="mg-del-cancel"' + (st.deleting ? ' disabled' : '') + '>取消</button>' +
                  '<button type="button" class="btn danger-outline sm" id="mg-del-confirm"' + (st.deleting ? ' disabled' : '') + '>' + (st.deleting ? '删除中…' : '确认删除') + '</button>' +
                '</div>' +
              '</div>';
          }

          bodyHtml +=
            '<div class="mg-section-title">关联节点 (' + related.length + ')</div>' +
            '<div class="mg-rel-list">' +
              (related.length
                ? related.map(function (r) {
                    return '<button type="button" class="mg-rel-item" data-mg-jump="' + esc(r.node.id) + '">' +
                      '<span class="mg-rel-text">' + esc(r.node.label) + '</span>' +
                      '<span class="mg-rel-kind">' + esc(r.kind) + '</span></button>';
                  }).join('')
                : '<div class="muted small">暂无关联节点。</div>') +
            '</div>';

          footHtml =
            '<button type="button" class="btn ' + (nd.confirmed ? 'ghost' : 'primary') + ' sm" id="mg-act-confirm">' +
              SVG_ICON.check + '<span>' + (nd.confirmed ? '取消确认' : '确认') + '</span></button>' +
            '<button type="button" class="btn ghost sm" id="mg-act-edit">' + SVG_ICON.edit + '<span>纠正</span></button>' +
            '<span class="spacer"></span>' +
            '<button type="button" class="btn ghost danger-text sm" id="mg-act-delete"' + (st.deleting ? ' disabled' : '') + '>' +
              SVG_ICON.trash + '<span>删除</span></button>';
        }
      } else {
        // Entity node detail
        bodyHtml =
          '<div class="mg-detail-text"><strong>' + esc(nd.label) + '</strong><br>共被 ' + nd.refCount + ' 条记忆提及。</div>' +
          '<div class="mg-section-title">相关记忆 (' + related.length + ')</div>' +
          '<div class="mg-rel-list">' +
            related.map(function (r) {
              return '<button type="button" class="mg-rel-item" data-mg-jump="' + esc(r.node.id) + '">' +
                '<span class="mg-rel-text">' + esc(r.node.fullText || r.node.label) + '</span>' +
                '<span class="mg-rel-kind">' + esc(r.kind) + '</span></button>';
            }).join('') +
          '</div>';
      }

      drawerBodyEl.innerHTML = bodyHtml;
      drawerFootEl.innerHTML = footHtml;
      drawerEl.classList.add('open');
      drawerEl.setAttribute('aria-hidden', 'false');
      stageEl.classList.add('drawer-open');
    }

    function closeDrawer() {
      st.selectedId = null;
      st.editingId = null;
      st.editError = '';
      st.confirmDeleteId = null;
      drawerEl.classList.remove('open');
      drawerEl.setAttribute('aria-hidden', 'true');
      stageEl.classList.remove('drawer-open');
      requestDraw();
    }

    // --------------------------------------------------------- Sync back to list view
    function decorateListRows() {
      if (!listEl) return;
      var delBtns = listEl.querySelectorAll('[data-memory-delete]');
      delBtns.forEach(function (btn) {
        var rawId = btn.getAttribute('data-memory-delete');
        if (!rawId) return;
        var ann = st.annotations[rawId];
        var row = btn.closest('.plugin-row') || btn.parentElement.parentElement;
        if (!row) return;
        var titleEl = row.querySelector('.plugin-title, .row-title, strong, b') || row.firstElementChild;
        if (!titleEl) return;
        // Remove old badges first
        titleEl.querySelectorAll('.mg-sync-badge').forEach(function (b) { b.remove(); });
        if (!ann) return;
        if (ann.correctedText) {
          var firstTextNode = null;
          for (var c = 0; c < titleEl.childNodes.length; c++) {
            if (titleEl.childNodes[c].nodeType === 3 && titleEl.childNodes[c].textContent.trim()) {
              firstTextNode = titleEl.childNodes[c];
              break;
            }
          }
          if (firstTextNode && firstTextNode.textContent !== ann.correctedText) {
            firstTextNode.textContent = ann.correctedText;
          }
          var corr = document.createElement('span');
          corr.className = 'mg-sync-badge corrected';
          corr.textContent = '已纠正';
          titleEl.appendChild(corr);
        }
        if (ann.confirmed) {
          var conf = document.createElement('span');
          conf.className = 'mg-sync-badge confirmed';
          conf.textContent = '已确认';
          titleEl.appendChild(conf);
        }
      });
    }

    function removeEntryFromListDOM(rawId) {
      var btn = listEl.querySelector('[data-memory-delete="' + rawId.replace(/"/g, '') + '"]');
      if (btn) {
        var row = btn.closest('.plugin-row');
        if (row) row.remove();
      }
      var countEl = document.getElementById('data-memory-count');
      if (countEl) countEl.textContent = st.realEntries.length + ' 条';
      var badgeEl = document.getElementById('memory-tab-badge-memory');
      if (badgeEl) badgeEl.textContent = String(st.realEntries.length);
    }

    // --------------------------------------------------------- Drawer actions
    function toggleConfirmSelected() {
      var idx = st.nodeIndex.get(st.selectedId);
      if (idx === undefined) return;
      var nd = st.filtered.nodes[idx];
      if (!nd || nd.type !== 'memory') return;
      var nextVal = !nd.confirmed;
      st.annotations[nd.rawId] = Object.assign({}, st.annotations[nd.rawId], {
        confirmed: nextVal,
        updatedAt: Date.now(),
      });
      saveAnnotations(st.annotations);
      nd.confirmed = nextVal;
      renderDrawer();
      decorateListRows();
      requestDraw();
      showToast(nextVal ? '已确认该条记忆' : '已取消确认', 'ok');
    }

    function saveEditSelected() {
      var idx = st.nodeIndex.get(st.selectedId);
      if (idx === undefined) return;
      var nd = st.filtered.nodes[idx];
      var ta = document.getElementById('mg-edit-textarea');
      if (!nd || !ta) return;
      var val = ta.value.trim();
      if (!val) {
        st.editError = '记忆内容不能为空。';
        renderDrawer();
        var refTa = document.getElementById('mg-edit-textarea');
        if (refTa) refTa.focus();
        return;
      }
      if (val.length > 500) {
        st.editError = '记忆内容请控制在 500 字以内。';
        renderDrawer();
        return;
      }
      st.editError = '';
      st.annotations[nd.rawId] = Object.assign({}, st.annotations[nd.rawId], {
        correctedText: val === nd.originalText ? undefined : val,
        updatedAt: Date.now(),
      });
      if (!st.annotations[nd.rawId].correctedText) delete st.annotations[nd.rawId].correctedText;
      saveAnnotations(st.annotations);
      st.editingId = null;
      rebuildGraph(true);
      showToast('已纠正记忆并更新星图关联', 'ok');
    }

    function restoreOriginalSelected() {
      var idx = st.nodeIndex.get(st.selectedId);
      if (idx === undefined) return;
      var nd = st.filtered.nodes[idx];
      if (!nd) return;
      if (st.annotations[nd.rawId]) {
        delete st.annotations[nd.rawId].correctedText;
        st.annotations[nd.rawId].updatedAt = Date.now();
        saveAnnotations(st.annotations);
      }
      st.editingId = null;
      st.editError = '';
      rebuildGraph(true);
      showToast('已还原记忆原文', 'ok');
    }

    function performDeleteSelected() {
      if (st.deleting) return;
      var idx = st.nodeIndex.get(st.selectedId);
      if (idx === undefined) return;
      var nd = st.filtered.nodes[idx];
      if (!nd || nd.type !== 'memory') return;

      if (st.source === 'mock') {
        st.mockEntries = st.mockEntries.filter(function (item) { return item.id !== nd.rawId; });
        st.confirmDeleteId = null;
        st.selectedId = null;
        rebuildGraph(false);
        showToast('已从示例星图移除', 'ok');
        return;
      }

      st.deleting = true;
      renderDrawer();
      apiFetch('/api/data/memory/delete', {
        method: 'POST',
        body: { file: nd.file, id: nd.rawId, confirm: 'DELETE' },
      }).then(function () {
        st.realEntries = st.realEntries.filter(function (item) { return String(item.id) !== nd.rawId; });
        delete st.annotations[nd.rawId];
        saveAnnotations(st.annotations);
        st.confirmDeleteId = null;
        st.selectedId = null;
        removeEntryFromListDOM(nd.rawId);
        rebuildGraph(false);
        showToast('已删除记忆（后端已自动备份）', 'ok');
      }).catch(function (err) {
        showToast('删除失败：' + err.message, 'bad');
      }).finally(function () {
        st.deleting = false;
        renderDrawer();
      });
    }

    // --------------------------------------------------------- Search dropdown
    function renderSearchDropdown() {
      var kw = (st.search || '').trim().toLowerCase();
      if (!kw) {
        searchDd.classList.add('hidden');
        return;
      }
      var matches = st.filtered.nodes.filter(function (nd) {
        var hay = (nd.fullText + ' ' + nd.label + ' ' + (nd.category || '') + ' ' + (nd.tags || []).join(' ')).toLowerCase();
        return hay.indexOf(kw) !== -1;
      }).slice(0, 10);
      if (!matches.length) {
        searchDd.innerHTML = '<div class="muted small" style="padding:6px 8px">未找到匹配节点</div>';
      } else {
        searchDd.innerHTML = matches.map(function (nd) {
          return '<button type="button" class="mg-search-opt" data-mg-search-pick="' + esc(nd.id) + '">' +
            '<span class="mg-rel-text">' + esc(shortLabel(nd.fullText || nd.label, 28)) + '</span>' +
            '<span class="mg-search-opt-tag">' + esc(NODE_TYPE_META[nd.type].label) + '</span></button>';
        }).join('');
      }
      searchDd.classList.remove('hidden');
    }

    // --------------------------------------------------------- View switching
    function setView(nextView) {
      st.view = nextView === 'graph' ? 'graph' : 'list';
      memoryCard.dataset.mgView = st.view;
      try { localStorage.setItem(GRAPH_VIEW_PREF_KEY, st.view); } catch (e) { /* ignore */ }
      viewSwitch.querySelectorAll('[data-mg-view]').forEach(function (btn) {
        var active = btn.dataset.mgView === st.view;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
      var isGraph = st.view === 'graph';
      shell.classList.toggle('hidden', !isGraph);
      listEl.classList.toggle('hidden', isGraph);
      if (isGraph) {
        resizeCanvas();
        if (st.source === 'real' && !st.realLoaded) {
          fetchRealData(false).then(function () {
            rebuildGraph(true);
            requestDraw();
          });
        } else {
          rebuildGraph(true);
          requestDraw();
        }
      } else {
        decorateListRows();
      }
    }

    // --------------------------------------------------------- Event bindings
    viewSwitch.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-mg-view]');
      if (btn) setView(btn.dataset.mgView);
    });

    shell.querySelector('.mg-toolbar').addEventListener('click', function (e) {
      var srcBtn = e.target.closest('[data-mg-source]');
      if (srcBtn) {
        st.source = srcBtn.dataset.mgSource;
        if (st.source === 'real') fetchRealData(false);
        else rebuildGraph(false);
        return;
      }
      var ntBtn = e.target.closest('[data-mg-node-type]');
      if (ntBtn) {
        var nt = ntBtn.dataset.mgNodeType;
        if (st.nodeTypes.has(nt)) st.nodeTypes.delete(nt);
        else st.nodeTypes.add(nt);
        var active = st.nodeTypes.has(nt);
        ntBtn.classList.toggle('active', active);
        ntBtn.setAttribute('aria-pressed', String(active));
        rebuildGraph(true);
        return;
      }
      var etBtn = e.target.closest('[data-mg-edge-type]');
      if (etBtn) {
        var et = etBtn.dataset.mgEdgeType;
        if (st.edgeTypes.has(et)) st.edgeTypes.delete(et);
        else st.edgeTypes.add(et);
        var eActive = st.edgeTypes.has(et);
        etBtn.classList.toggle('active', eActive);
        etBtn.setAttribute('aria-pressed', String(eActive));
        rebuildGraph(true);
      }
    });

    document.getElementById('mg-time-select').addEventListener('change', function (e) {
      st.timeRange = e.target.value;
      rebuildGraph(true);
    });

    document.getElementById('mg-topn-select').addEventListener('change', function (e) {
      st.topN = Number(e.target.value) || 0;
      rebuildGraph(true);
    });

    searchInput.addEventListener('input', function (e) {
      st.search = e.target.value;
      renderSearchDropdown();
      if (mainSearchInput && mainSearchInput.value !== st.search) {
        mainSearchInput.value = st.search;
      }
    });

    searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        var first = searchDd.querySelector('[data-mg-search-pick]');
        if (first) {
          focusNode(first.dataset.mgSearchPick, true);
          searchDd.classList.add('hidden');
        }
      } else if (e.key === 'Escape') {
        searchDd.classList.add('hidden');
      }
    });

    searchDd.addEventListener('click', function (e) {
      var opt = e.target.closest('[data-mg-search-pick]');
      if (opt) {
        focusNode(opt.dataset.mgSearchPick, true);
        searchDd.classList.add('hidden');
      }
    });

    document.addEventListener('click', function (e) {
      if (!e.target.closest('.mg-search-wrap')) searchDd.classList.add('hidden');
    });

    if (mainSearchInput) {
      mainSearchInput.addEventListener('input', function () {
        if (searchInput.value !== mainSearchInput.value) {
          searchInput.value = mainSearchInput.value;
          st.search = mainSearchInput.value;
          if (st.view === 'graph') renderSearchDropdown();
        }
      });
    }

    document.getElementById('mg-zoom-in').addEventListener('click', function () {
      st.camZoom = Math.min(3.2, st.camZoom * 1.24);
      requestDraw();
    });
    document.getElementById('mg-zoom-out').addEventListener('click', function () {
      st.camZoom = Math.max(0.32, st.camZoom / 1.24);
      requestDraw();
    });
    document.getElementById('mg-center-btn').addEventListener('click', resetCamera);
    document.getElementById('mg-reheat-btn').addEventListener('click', reheatLayout);
    document.getElementById('mg-load-mock-btn').addEventListener('click', function () {
      st.source = 'mock';
      rebuildGraph(false);
    });
    document.getElementById('mg-retry-real-btn').addEventListener('click', function () {
      fetchRealData(false);
    });

    document.getElementById('mg-drawer-close').addEventListener('click', closeDrawer);
    drawerEl.addEventListener('click', function (e) {
      var jump = e.target.closest('[data-mg-jump]');
      if (jump) { focusNode(jump.dataset.mgJump, true); return; }
      if (e.target.closest('#mg-act-confirm')) { toggleConfirmSelected(); return; }
      if (e.target.closest('#mg-act-edit')) {
        st.editingId = st.selectedId;
        st.editError = '';
        st.confirmDeleteId = null;
        renderDrawer();
        var ta = document.getElementById('mg-edit-textarea');
        if (ta) ta.focus();
        return;
      }
      if (e.target.closest('#mg-edit-cancel')) {
        st.editingId = null;
        st.editError = '';
        renderDrawer();
        return;
      }
      if (e.target.closest('#mg-edit-save')) { saveEditSelected(); return; }
      if (e.target.closest('#mg-edit-restore')) { restoreOriginalSelected(); return; }
      if (e.target.closest('#mg-act-delete')) {
        st.confirmDeleteId = st.selectedId;
        renderDrawer();
        return;
      }
      if (e.target.closest('#mg-del-cancel')) {
        st.confirmDeleteId = null;
        renderDrawer();
        return;
      }
      if (e.target.closest('#mg-del-confirm')) { performDeleteSelected(); }
    });

    // Canvas pointer interactions
    canvas.addEventListener('pointerdown', function (e) {
      var rect = canvas.getBoundingClientRect();
      var sx = e.clientX - rect.left;
      var sy = e.clientY - rect.top;
      var idx = hitTest(sx, sy);
      st.dragStartX = sx;
      st.dragStartY = sy;
      st.dragMoved = false;
      st.animCam = null;

      if (idx >= 0 && !st.filtered.nodes[idx].pinned) {
        st.dragMode = 'node';
        st.dragNodeIdx = idx;
      } else {
        st.dragMode = 'pan';
        st.camStartX = st.camX;
        st.camStartY = st.camY;
      }
      tooltipEl.classList.remove('show');
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });

    canvas.addEventListener('pointermove', function (e) {
      var rect = canvas.getBoundingClientRect();
      var sx = e.clientX - rect.left;
      var sy = e.clientY - rect.top;

      if (st.dragMode === 'node') {
        if (Math.hypot(sx - st.dragStartX, sy - st.dragStartY) > 3) st.dragMoved = true;
        var w = screenToWorld(sx, sy);
        if (st.dragNodeIdx >= 0 && st.dragNodeIdx * 2 + 1 < st.positions.length) {
          st.positions[st.dragNodeIdx * 2] = w.x;
          st.positions[st.dragNodeIdx * 2 + 1] = w.y;
          rebuildSpatialGrid();
          if (st.worker) st.worker.postMessage({ type: 'drag', index: st.dragNodeIdx, x: w.x, y: w.y });
          else if (st.fallbackSim) st.fallbackSim.setDrag(st.dragNodeIdx, w.x, w.y);
          requestDraw();
        }
        return;
      }
      if (st.dragMode === 'pan') {
        var dx = sx - st.dragStartX;
        var dy = sy - st.dragStartY;
        if (Math.hypot(dx, dy) > 3) st.dragMoved = true;
        st.camX = st.camStartX - dx / st.camZoom;
        st.camY = st.camStartY - dy / st.camZoom;
        requestDraw();
        return;
      }

      var idx = hitTest(sx, sy);
      var newHov = idx >= 0 ? st.filtered.nodes[idx].id : null;
      canvas.style.cursor = idx >= 0 ? 'pointer' : 'grab';
      if (newHov !== st.hoveredId) {
        st.hoveredId = newHov;
        requestDraw();
      }
      updateTooltip(sx, sy, idx);
    });

    function endPointer(e) {
      if (!st.dragMode) return;
      var rect = canvas.getBoundingClientRect();
      var sx = e.clientX - rect.left;
      var sy = e.clientY - rect.top;

      if (st.dragMode === 'node') {
        if (st.worker) st.worker.postMessage({ type: 'release' });
        else if (st.fallbackSim) st.fallbackSim.releaseDrag();
      }
      if (!st.dragMoved) {
        var idx = hitTest(sx, sy);
        if (idx >= 0) {
          st.selectedId = st.filtered.nodes[idx].id;
          st.focusIndex = idx;
          st.editingId = null;
          st.confirmDeleteId = null;
          renderDrawer();
          requestDraw();
        } else {
          closeDrawer();
        }
      }
      st.dragMode = null;
      st.dragNodeIdx = -1;
    }

    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('pointerleave', function () {
      if (!st.dragMode && st.hoveredId) {
        st.hoveredId = null;
        tooltipEl.classList.remove('show');
        requestDraw();
      }
    });

    canvas.addEventListener('dblclick', function (e) {
      var rect = canvas.getBoundingClientRect();
      if (hitTest(e.clientX - rect.left, e.clientY - rect.top) < 0) {
        resetCamera();
      }
    });

    canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      var rect = canvas.getBoundingClientRect();
      var sx = e.clientX - rect.left;
      var sy = e.clientY - rect.top;
      var before = screenToWorld(sx, sy);
      var factor = e.deltaY < 0 ? 1.12 : 0.89;
      st.camZoom = Math.max(0.32, Math.min(3.2, st.camZoom * factor));
      var after = screenToWorld(sx, sy);
      st.camX += before.x - after.x;
      st.camY += before.y - after.y;
      st.animCam = null;
      requestDraw();
    }, { passive: false });

    // Keyboard accessibility
    canvas.addEventListener('keydown', function (e) {
      var n = st.filtered.nodes.length;
      if (!n) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ']') {
        e.preventDefault();
        st.focusIndex = (st.focusIndex + 1 + n) % n;
        st.hoveredId = st.filtered.nodes[st.focusIndex].id;
        focusNode(st.hoveredId, false);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === '[') {
        e.preventDefault();
        st.focusIndex = (st.focusIndex - 1 + n) % n;
        st.hoveredId = st.filtered.nodes[st.focusIndex].id;
        focusNode(st.hoveredId, false);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        var targetId = st.hoveredId || (st.focusIndex >= 0 ? st.filtered.nodes[st.focusIndex].id : st.filtered.nodes[0].id);
        focusNode(targetId, true);
      } else if (e.key === '+' || e.key === '=') {
        st.camZoom = Math.min(3.2, st.camZoom * 1.2);
        requestDraw();
      } else if (e.key === '-') {
        st.camZoom = Math.max(0.32, st.camZoom / 1.2);
        requestDraw();
      } else if (e.key === '0') {
        resetCamera();
      } else if (e.key === 'Escape') {
        closeDrawer();
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && st.view === 'graph' && drawerEl.classList.contains('open')) {
        closeDrawer();
      }
    });

    // Theme observer
    var themeObs = new MutationObserver(function () {
      st.palette = getPalette();
      requestDraw();
    });
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    // Resize observer
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(function () {
        if (st.view === 'graph') {
          resizeCanvas();
          requestDraw();
        }
      }).observe(stageEl);
    }

    // List view sync observer (list -> graph + re-decorate badges)
    var listObsTimer = null;
    new MutationObserver(function () {
      if (listObsTimer) clearTimeout(listObsTimer);
      listObsTimer = setTimeout(function () {
        decorateListRows();
        if (st.source === 'real' && st.realLoaded) {
          var sig = listEl.querySelectorAll('[data-memory-delete]').length + ':' +
            Array.from(listEl.querySelectorAll('[data-memory-delete]')).map(function (el) { return el.dataset.memoryDelete; }).join(',');
          if (sig !== st.lastListHtmlSig) {
            st.lastListHtmlSig = sig;
            if (!st.deleting) fetchRealData(true);
          }
        }
      }, 120);
    }).observe(listEl, { childList: true });

    // Card visibility observer (lazy-init canvas when user switches to 长期记忆 tab)
    new MutationObserver(function () {
      if (!memoryCard.classList.contains('hidden') && st.view === 'graph') {
        resizeCanvas();
        if (st.source === 'real' && !st.realLoaded) fetchRealData(true);
        requestDraw();
      }
    }).observe(memoryCard, { attributes: true, attributeFilter: ['class'] });

    // Initial view state
    setView(st.view);

    // Async sync annotations with backend (merge by updatedAt, migrate localStorage)
    apiFetch('/api/data/memory/annotations').then(function (resp) {
      if (!resp || !resp.annotations || typeof resp.annotations !== 'object') return;
      var remote = sanitizeAnnotationsMap(resp.annotations);
      var local = sanitizeAnnotationsMap(st.annotations);
      var merged = mergeAnnotations(local, remote);
      var localChanged = !annotationsEqual(local, merged);
      var remoteChanged = !annotationsEqual(remote, merged);
      st.annotations = merged;
      writeAnnotationsLocal(merged);
      if (localChanged) {
        if (st.view === 'graph') rebuildGraph(true);
        else decorateListRows();
      }
      if (remoteChanged) {
        postAnnotationsToBackend(merged);
      }
    }).catch(function () { /* keep localStorage annotations when backend fetch fails */ });

    // Public debug / integration handle
    window.CompanionMemoryGraph = {
      setView: setView,
      setSource: function (src) {
        st.source = src === 'mock' ? 'mock' : 'real';
        if (st.source === 'real') return fetchRealData(false);
        rebuildGraph(false);
        return Promise.resolve();
      },
      selectNode: function (id) {
        focusNode(id, true);
      },
      refresh: function () { return fetchRealData(false); },
      getStats: function () {
        return {
          view: st.view,
          source: st.source,
          persona: st.personaName,
          workerActive: Boolean(st.worker),
          totalNodes: st.graph.nodes.length,
          visibleNodes: st.filtered.nodes.length,
          visibleEdges: st.filtered.edges.length,
          selectedId: st.selectedId,
          alpha: st.alpha,
        };
      },
      getNodeIds: function () {
        return st.filtered.nodes.map(function (n) { return n.id; });
      },
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootMainUI);
  } else {
    bootMainUI();
  }
})();
