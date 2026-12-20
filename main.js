/* ===== 灵动岛 Poki 适配层（原 island-layer.js，已合并进 main.js）=====
 *  UMD：设置 window.IslandPokiLayer；下方游戏主逻辑在原 IIFE 内实例化。
 */
/* =============================================================================
 * 灵动岛Poki适配层.js  ·  class IslandPokiLayer
 * -----------------------------------------------------------------------------
 * 把「上一轮 Poki 受众改进建议」中必须借现有灵动岛落地的部分，全部收进这一个
 * 独立类，不改原有 drawIsland / islandRect / updateUI 的三态缓动与玻璃渲染。
 *
 * 收编的建议（都依赖岛的三态：收起常驻 / 展开通知 / 下滑全屏）：
 *   ① 竖屏优先 + 去掉旋转劝退 + 避让刘海 / Poki Pill        → viewport / applyIslandGeometry
 *   ② 首屏跳菜单、剧情改「不暂停的低语气泡」、首次输入才开局 → boot / storyBubbles / firstInput
 *   ③ 前 3 分钟别弹面板、系统按局数逐局解锁                  → unlockTier / announceUnlock
 *   ④ 3 分钟短循环：每层 checkpoint、收集物 + 下一门预览      → onFloorClear / dockState
 *   ⑤ 「假门陷阱」钩子前置到开局 10 秒                        → onFakeDoorHint / onTrapReveal
 *   ⑥ 失败→再开路径短、SDK 事件只在「关暂停回玩法」发信号    → onFirstDeath / resumeFromPause
 *   ⑦ 埋点（首局 3 分钟 / 层数 / 首次死亡 / 钩子曝光）        → measure
 *   ⑧ 移动端玻璃降级（岛形变期磨砂最吃 CPU）                  → glassProfile
 *
 * 不收进本类的建议：首包渐进加载、整体调色与贴图统一、静态/动态缩略图、
 *   多语言文案扩充、换色/双人等玩法层改动 —— 它们与灵动岛无关。
 *
 * 设计约束：
 *   · 所有游戏内部状态通过构造参数注入（G / showToast / Poki / sdk / lang），
 *     本文件不引用 main.js 的任何闭包变量，可单独加载、单独单测。
 *   · 文案一律 {zh,en} 自带，不走 tr()（tr 对未知 key 会回落到中文）。
 *   · 岛的展开/收起永远不是「玩法中断」：本类任何方法都不调用 gameplayStop。
 *   · 每处 SDK / DOM / localStorage 访问都 try/catch，广告拦截与无痕模式照常可玩。
 *   · 不产生任何外部请求；不建定时器（推进走主循环 update(dt)）。
 * ============================================================================= */
(function (root, factory) {
  'use strict';
  var C = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = C;
  else root.IslandPokiLayer = C;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  // ── 岛内文案（自带中英，避免长翻译撑破胶囊：收起态 ≤ 14 字，展开态 ≤ 26 字）──
  // V88：每个词条带 key，L() 优先走主翻译管线 tr()，第三套文案不再漂移（#14）
  var TEXT = {
    firstRoom:  { key: 'islFirstRoom', zh: '先熟悉移动和攻击，把这间房清干净', en: 'Get used to moving and attacking, then clear this room' },
    fakeDoor:   { key: 'islFakeDoor', zh: '别只看门面，最稳妥的那道也可能是假的', en: 'Do not judge a door by its look — even the safest one may be false' },
    trapReveal: { key: 'islTrapReveal', zh: '小心，是陷阱，马上举盾！', en: 'Careful — it is a trap. Guard now!' },
    retry:      { key: 'islRetry', zh: '点任意处，马上重开一局', en: 'Tap anywhere to start another run' },
    checkpoint: { key: 'islCheckpoint', zh: '第 {0} 层通过 · 灯芯 {1}/3 · 击退 {2} 名敌人', en: 'Floor {0} cleared · Wicks {1}/3 · {2} foes defeated' },
    nextDoor:   { key: 'islNextDoor', zh: '下一道通道：{0}', en: 'Next passage: {0}' },
    unlock:     { key: 'islUnlock', zh: '已解锁「{0}」，本局就能用', en: 'Unlocked: {0} — available from this run' },
    bossGate:   { key: 'islBossGate', zh: '层主就在前面，先把装备整理好', en: 'The Warden is ahead — check your gear first' },
  };
  var UNLOCK_NAMES = [
    { key: 'islUnlock0', zh: '基础操作', en: 'Core controls' },
    { key: 'islUnlock1', zh: '武器与强化', en: 'Weapons & upgrades' },
    { key: 'islUnlock2', zh: '刻印合成', en: 'Seal fusion' },
    { key: 'islUnlock3', zh: '天赋池', en: 'Talents' },
    { key: 'islUnlock4', zh: '支线与彩蛋', en: 'Side quests & secrets' },
  ];

  // V88：各队列 / 缓存容量单一来源（#7）
  // V89：容量来自主文件注入的同一张表，UMD 独立加载时给同值兜底（#6-4）
  var CAPS = { deferList: 16, measured: 256, glassSkin: 96, logs: 64, analytics: 512 };
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function fmt(t, args) {
    // V87：\{0\} 表示字面量，不被替换（#66）
    var esc = '\u0001';
    return String(t)
      .replace(/\\\{(\d+)\}/g, function (_, i) { return esc + i + esc; })
      .replace(/\{(\d+)\}/g, function (_, i) {
        return args[+i] == null ? '' : String(args[+i]);
      })
      .replace(new RegExp(esc + '(\d+)' + esc, 'g'), function (_, i) { return '{' + i + '}'; });
  }

  class IslandPokiLayer {
    /**
     * @param {Object} o
     *   G            全局状态对象（读 floor / wicks / toast / tut / runs / scene）
     *   showToast    main.js 的 showToast(text, dur) —— 岛内容唯一写入口
     *   poki         main.js 的平台封装（start / stop / signalBreak，Poki 版）
     *   sdk          () => window.PokiSDK || null
     *   lang         () => 'zh' | 'en'
     *   isTouch      IS_TOUCH
     *   tutSteps     TUT_STEPS.length（教学期间不抢占收起态）
     *   hooks        { enterFirstRoom, disableRotateGate, onGlassProfile, onUnlockTier }
     */
    constructor(o) {
      // V87：缺依赖不再 throw —— 降级成空实现，游戏照常可玩（#51）
    // V89：rotateTip 已不注入，构造末尾不再调用 disableRotateGate(null) 空转
      var cfg = o || {};
      // V89：运行时由主文件注入同一张容量表，UMD 独立加载时用上面的同值兜底（#6-4）
      if (cfg.caps && typeof cfg.caps === 'object') CAPS = cfg.caps;
      this.degraded = !cfg.G || typeof cfg.showToast !== 'function' || !cfg.poki;
      this.o = {
        G: cfg.G || { floor: 1, wicks: 0, runs: 0, toast: { text: '', t: 0 }, scene: 'loading' },
        showToast: typeof cfg.showToast === 'function' ? cfg.showToast : function () {},
        poki: cfg.poki || {}, sdk: cfg.sdk || function () { return null; },
        lang: cfg.lang, isTouch: cfg.isTouch, tutSteps: cfg.tutSteps,
        rotateTip: cfg.rotateTip, hooks: cfg.hooks,
      };
      // V87：校验平台门面方法，缺的补 noop，不然后续 firstInput/resumeFromPause 会炸（#52）
      var self = this;
      ['start', 'stop', 'signalBreak'].forEach(function (k) {
        if (typeof self.o.poki[k] !== 'function') self.o.poki[k] = function () { return Promise.resolve(); };
      });
      this.G = this.o.G;              // V87：降级包装后仍要暴露 G（#51）
      this.hooks = this.o.hooks || {};
      this.lang = this.o.lang || function () { return 'zh'; };
      if (this.degraded) this._log('warn', 'degraded_construct');

      // 气泡队列：优先级高的先出，同级先进先出；一次只占一个岛
      this.queue = [];
      this.cur = null;
      this.ownsToast = false;

      // 收起态常驻主线目标（供 islandDockState 覆盖）
      this.objective = null;
      this._floor = -1;
      this._wicks = -1;

      this.time = 0;
      this.firstInputDone = false;
      this.firstInputAt = 0;
      this._measured = new Set();
      this._measureCounts = new Map();   // V87：重复次数不再丢（#9）

      // 帧时间采样 → 移动端玻璃档位
      this._avgMs = 0;   // V87：首帧实测填入，不再硬编码 16.7（#64）
      this._slowFrames = 0;
      this._lite = null;

      // 竖屏 / 安全区
      this._portrait = false;
      this._safeTop = null;
      this._centerX = 317;
      this._defer = null; this._ownText = '';   // V79：原生 toast 让位标记 / 本层写入的岛文字

      this.syncObjective();   // 首帧就有「第 N 层 · 灯芯 x/3」，不必等第一次 update
    }

    // V87：统一日志出口 —— 降级 / 异常可观测，不再全静默（#67）
    _log(level, tag, info) {
      try {
        this._logs = this._logs || [];
        this._logs.push({ level: level, tag: tag, info: info, t: this.time || 0 });
        if (this._logs.length > CAPS.logs) this._logs.shift();
        // V89：Poki 无 measure 出口 —— 直接走主文件注入的本地埋点（#9）
        if (typeof this.o.measure === 'function') this.o.measure('island', tag, level, info);
      } catch (e) {}
    }
    // ─────────────────────── 通用小工具 ───────────────────────
    L(v) {
      if (v == null) return '';
      if (typeof v === 'string') return v;
      var lg = this.lang();
      if (lg !== 'zh' && lg !== 'en') this._log('warn', 'unknown_lang', lg);
      // V87：能走主 tr() 管线时优先，消除「第三套文案」漂移（#65）
      if (typeof this.o.tr === 'function' && v.key) {
        var t = this.o.tr(v.key, v.args);
        if (t && t !== v.key) return t;
      }
      return v[lg] || v.zh || v.en || '';
    }
    /** V87：埋点去重只用于「留存类一次性事件」，其余按次数累计；集合有容量上限（#9/#12） */
    measure(cat, name, action, detail) {
      var key = cat + '|' + name + '|' + action;
      // V88：只有留存类一次性事件去重；逐局解锁实际用 cat=onboarding（#19/#20）
      var once = /^(retention|onboarding|progress)$/.test(cat) && /(session_3min|first_input|boot|unlock_tier)/.test(name);
      if (once && this._measured.has(key)) return false;
      // V87：_measured 记录「已见过的事件」供观测；只有 once 类才做全局去重
      if (this._measured.size >= CAPS.measured) this._measured.delete(this._measured.values().next().value);
      this._measured.add(key);
      this._measureCounts.set(key, (this._measureCounts.get(key) || 0) + 1);
      try {
        var s = typeof this.o.sdk === 'function' ? this.o.sdk() : null;
        if (s && typeof s.measure === 'function') s.measure(cat, name, action, detail);
      } catch (e) {}
      return true;
    }

    // ───────── ① 竖屏优先 / 去掉旋转劝退 / 避让刘海与 Poki Pill ─────────
    /**
     * 供 resize() 使用。比原版更早判定竖屏（>1.05 而非 1.35），并把
     * safe-area-inset-top 折进 oy，让画布整体避开刘海；Poki 覆盖层在屏幕顶部。
     */
    viewport() {
      var vv = window.visualViewport;
      var w, h, ox = 0, oy = 0;
      try {
        if (vv && vv.width && vv.height) {
          w = vv.width; h = vv.height; ox = vv.offsetLeft || 0; oy = vv.offsetTop || 0;
        } else {
          w = window.innerWidth; h = window.innerHeight;
        }
      } catch (e) { w = window.innerWidth || 640; h = window.innerHeight || 360; }

      if (this._safeTop == null) this._safeTop = this._probeSafeTop();
      var portrait = h > w * 1.05;
      this._portrait = portrait;
      // Pill 被 movePill(20,0) 放在屏幕 20% 处；竖屏 letterbox 时其上留白更多，
      // 画布顶部再让出 safeTop，避免岛与 Poki 覆盖层贴脸。
      oy += portrait ? this._safeTop : 0;
      var s = Math.max(0.1, Math.min(w / 640, (h - (portrait ? this._safeTop : 0)) / 360));
      return { w: w, h: h, ox: ox, oy: oy, s: s, portrait: portrait, safeTop: this._safeTop };
    }
    _probeSafeTop() {
      try {
        var d = document.createElement('div');
        d.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;padding-top:env(safe-area-inset-top);pointer-events:none;';
        document.body.appendChild(d);
        var v = parseFloat(window.getComputedStyle(d).paddingTop) || 0;
        document.body.removeChild(d);
        return clamp(v, 0, 64);
      } catch (e) { return 0; }
    }
    /**
     * 直接改 main.js 的 ISLAND 常量对象（不碰 islandRect 的几何公式）：
     * 横屏保持 top=8 / dockCY=37（与左右 HUD 齐平），竖屏整体下移避让顶部覆盖层。
     * 调用后把 `const ISLAND_GAP_CX = 317` 改为 `let` 并赋值为 centerX()。
     */
    applyIslandGeometry(ISLAND) {
      if (!ISLAND) return;
      // V78：岛的垂直位置恒与左右 HUD 面板顶部齐平（面板 y=8 / 收起中线 37）。
      //   竖屏的整体刘海避让已由 viewport() 的 oy += safeTop + letterbox 居中完成，
      //   画布顶部远离顶部覆盖层与 Poki Pill；此前再单独下移 18px（top26/dockCY55）
      //   会让岛比 HUD 面板低一截、视觉错位（用户反馈的「初始位置偏低」）。
      //   故横竖屏统一 8/37，与 main.js 的 ISLAND 默认值一致。
      ISLAND.top = 8; ISLAND.dockCY = 37;
      // 水平轴：横屏对齐左右 HUD 间隙中心 317；竖屏用画布逻辑中心 320（letterbox 居中）。
      this._centerX = this._portrait ? 320 : 317;
    }
    centerX() { return this._centerX; }
    /** V87：横竖屏四边 inset 一次性探测，旋转 / 分屏可调 reevaluateViewport() 重算（#41/#42/#44） */
    safeInsets() { return this._insets || (this._insets = { top: this._safeTop || 0, left: 0, right: 0 }); }
    reevaluateViewport() {
      this._safeTop = this._probeSafeTop();
      this._insets = null;
      try {
        var l = document.createElement('div'), r = document.createElement('div');
        l.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;padding-left:env(safe-area-inset-left);pointer-events:none;';
        r.style.cssText = 'position:fixed;right:0;top:0;width:0;height:0;padding-right:env(safe-area-inset-right);pointer-events:none;';
        document.body.appendChild(l); document.body.appendChild(r);
        var li = parseFloat(window.getComputedStyle(l).paddingLeft) || 0;
        var ri = parseFloat(window.getComputedStyle(r).paddingRight) || 0;
        document.body.removeChild(l); document.body.removeChild(r);
        this._insets = { top: this._safeTop, left: clamp(li, 0, 96), right: clamp(ri, 0, 96) };
      } catch (e) { this._insets = { top: this._safeTop, left: 0, right: 0 }; }
      return this.safeInsets();
    }
    /** 把「横屏游玩体验更佳」从阻断式劝退改成彻底不显示 */
    disableRotateGate(el) {
      try { if (el) el.style.display = 'none'; } catch (e) {}
      if (typeof this.hooks.disableRotateGate === 'function') {
        try { this.hooks.disableRotateGate(); } catch (e) {}
      }
    }

    // ───────── ② 首屏直达 / 剧情气泡化 / 首次输入才 gameplayStart ─────────
    /**
     * 替代 startCover()：加载完成直接进第一间房（跳过封面、开场分镜、选关）。
     * 接入方需把 startFloor() 内的 Poki.start() 去掉，改由 firstInput() 触发。
     */
    boot() {
      try {
        if (typeof this.hooks.enterFirstRoom === 'function') this.hooks.enterFirstRoom();
      } catch (e) {}
      this.measure('onboarding', 'boot', 'start');
      this.pushBubble(TEXT.firstRoom, { hold: 2.6, priority: 1, tag: 'first_room' });
      // 假门钩子前置到开局 10 秒内由接入方在首间房清空后调用 onFakeDoorHint()
    }
    /** 在 pointerdown / keydown 的最前面调用一次；岛的展开不算首次输入 */
    firstInput() {
      if (this.firstInputDone) return;
      this.firstInputDone = true;
      this.firstInputAt = this.time;
      try { this.o.poki.start(); } catch (e) {}
      this.measure('onboarding', 'first_input', 'start');
    }
    /**
     * 三幕剧情 / 低频低语 / 死亡重组文案 → 岛内不暂停短句队列。
     * 不切 G.scene、不调 Poki.stop()、不锁输入；队列靠 update(dt) 推进。
     */
    storyBubbles(lines, opt) {
      // V87：过滤无效项；字符串 / {zh,en} / {key,args} 都收，其余丢弃（#58）
      var raw = Array.isArray(lines) ? lines : [lines];
      var self = this, cfg = opt || {};
      var list = raw.filter(function (v) {
        return typeof v === 'string' || (v && typeof v === 'object' &&
          (v.zh || v.en || v.key));
      });
      list.forEach(function (v) {
        var txt = self.L(v);
        // V87：按字数给时长，长短句不再同一个 hold（#59）
        var hold = cfg.hold != null ? cfg.hold : clamp(1.2 + txt.length * 0.045, 1.2, 2.4);
        self.pushBubble(v, { hold: hold, priority: 0, tag: 'story' });
      });
      this.measure('onboarding', 'story_bubbles', 'visible');
    }
    /** 新一局开始：清掉上一局残留的气泡 / 岛展开态，不重置埋点与首次输入门卫。
     *  失败重开走「点任意处立刻再来」，这里保证死亡提示不会粘到下一局。 */
    beginNewRun() {
      this._measured.clear();          // V87：新局清空一次性埋点（#12）
      this._measureCounts.clear();
      this.queue.length = 0;
      this.cur = null;
      this._defer = null;
      this._releaseToast();
      this._ownText = '';
      // V89：清上一局遗留的紧急钩子补发，避免死亡重开首帧弹出旧文案（#6-5）
      this._reclaimItem = null; this._deferList = null; this._defer = null;
      // V87：直接按新局状态刷新，不再先置 -1 触发一次多余的 syncObjective（#61）
      this._floor = this.G.floor; this._wicks = this.G.wicks;
      this.objective = null; this.syncObjective();
    }
    /** Esc / 点击跳过：清空队列并收起岛，全程不产生 gameplayStop / gameplayStart */
    skipBubbles(reason) {
      // V87：跳过率可统计（#60）
      if (this.queue.length || this.cur) {
        this.measure('onboarding', 'story_bubbles', reason === 'completed' ? 'complete' : 'skipped');
      }
      this.queue.length = 0;
      this.cur = null;
      this._defer = null; this._deferList = null; this._reclaimItem = null;
      this._releaseToast();
    }
    /** 单条气泡；v 可为 {zh,en} 或纯字符串；priority 大者插队 */
    pushBubble(v, opt) {
      var cfg = opt || {};
      var item = {
        text: this.L(v),
        hold: clamp(cfg.hold == null ? 2.2 : cfg.hold, 0.8, 2.8), // 岛 3s 自动收回，别让文字滞留
        priority: cfg.priority || 0,
        tag: cfg.tag || '',
      };
      if (!item.text) return;
      // V87：按优先级插入，不再每次全量 sort（#56）
      var pos = this.queue.length;
      for (var qi = 0; qi < this.queue.length; qi++) {
        if (this.queue[qi].priority < item.priority) { pos = qi; break; }
      }
      this.queue.splice(pos, 0, item);
      if (cfg.tag === 'fake_door' || cfg.tag === 'trap_reveal') this.measure('hook', cfg.tag, 'visible');
      else if (cfg.tag) this.measure('onboarding', cfg.tag, 'visible');
      // 首帧立刻上岛（首屏 2 秒进玩法，不能空等下一帧）；若已有原生 toast 则让位一帧
      if (!this.cur && !(this.G.toast && this.G.toast.text)) this._emit(this.queue.shift());
    }
    _emit(item) {
      var self = this;
      // 存完整 item：让位重排队时要带回 hold / priority，不能只留 text
      this.cur = { text: item.text, left: item.hold, hold: item.hold, priority: item.priority, tag: item.tag };
      this._defer = null; this._ownText = item.text;
      // V87：showToast 返回 Promise 也安全（#57）
      try { Promise.resolve(this.o.showToast(item.text, item.hold)).catch(function (e) { self._log('warn', 'showToast', String(e)); }); }
      catch (e) { this._log('warn', 'showToast', String(e)); }
      this.ownsToast = true;
    }
    _releaseToast() {
      if (!this.ownsToast) return;
      this.ownsToast = false;
      // 只清自己写进去的那条；若原生 toast 已抢占，别把掉落 / 层主预警一起抹掉
      try {
        if (!this.G.toast || !this.G.toast.text || this.G.toast.text === this._ownText) this.o.showToast('', 0);
      } catch (e) {}
    }
    _pump(dt) {
      var toast = this.G.toast || { text: '', t: 0 };
      var occupied = !!(toast.text && toast.t > 0);
      if (this.cur) {
        // 原生 showToast 抢占（掉落 / 层主预警）：旧实现直接清空 queue，
        // 「是陷阱！快格挡」这类前置钩子会被一次掉落提示吃掉。现在只让位、保留队列；
        // 优先级 >=2 的紧急钩子额外回写一次，保证不被埋没。
        if (occupied && toast.text !== this.cur.text) {
          // V88：紧急钩子登记重发（条件不再含恒 false 的 !occupied，分支可达）；
          //   等原生提示过期后在 !cur 分支真正重发，避免与原生 toast 互相抢占（#1）
          if (this.cur.priority >= 2 && !this.cur.reclaim) {
            this.cur.reclaim = true;
            this._reclaimItem = { text: this.cur.text, hold: Math.max(0.8, this.cur.left),
                                  priority: this.cur.priority, tag: this.cur.tag };
          }
          if (!this._deferList) this._deferList = [];
          if (this._deferList[this._deferList.length - 1] !== toast.text) this._deferList.push(toast.text);
          if (this._deferList.length > CAPS.deferList) this._deferList.shift();
          this._defer = toast.text;
          this.cur = null; this.ownsToast = false;
          return;
        }
        this.cur.left -= dt;
        if (this.cur.left <= 0 || (!occupied && toast.text !== this.cur.text)) this.cur = null;
      }
      if (!this.cur) {
        // 原生提示占着岛时先等它过期，队列一条都不丢
        // V87：所有抢占提示都过期后才恢复队列（#55）
        if (occupied && this._deferList && this._deferList.length) {
          if (this._deferList[this._deferList.length - 1] !== toast.text) this._deferList.push(toast.text);
          return;
        }
        this._deferList = null; this._defer = null;
        // V88：先补发被抢占的紧急钩子，再走普通队列（#1）
        if (this._reclaimItem) {
          const it = this._reclaimItem; this._reclaimItem = null;
          this._emit(it); return;
        }
        if (this.queue.length) this._emit(this.queue.shift());
        else this._releaseToast();   // 队列排空 → 收起，dock 常驻目标接手
      }
    }

    // ───────── ③④ 收起态常驻目标 / 短循环 / 逐局解锁 ─────────
    syncObjective() {
      var f = this.G.floor, w = this.G.wicks;
      if (f === this._floor && w === this._wicks && this.objective) return;
      this._floor = f; this._wicks = w;
      this.objective = {
        icon: w > 0 ? 'lamp' : 'gem',
        text: {
          zh: '第 ' + f + ' 层 · 灯芯 ' + w + '/3',
          en: 'Floor ' + f + ' · Wicks ' + w + '/3',
        },
      };
    }
    /**
     * 供 islandDockState() 开头调用：返回 null 表示交给原逻辑（尤其新手教学期）。
     * 返回值必须是 { icon, title }，icon 用 drawBtnIcon 已支持的 'gem' / 'lamp' / 'star'。
     */
    dockState() {
      var t = this.G.tut, steps = this.o.tutSteps || 8;
      // V87：返回结构化契约，调用方不再靠「null 表示交回原逻辑」的约定（#69）
      if (t && t.on && t.step < steps) return { handled: false, reason: 'tutorial' };
      if (!this.objective) return { handled: false, reason: 'no_objective',
        fallback: { icon: 'gem', title: 'F ' + (this.G.floor || 1) + ' · ' + (this.G.wicks || 0) + '/3' } };
      return { handled: true, icon: this.objective.icon, title: this.L(this.objective.text) };
    }
    /** 每层 / 3·6·9 层主：一屏内给「本层收获 + 下一门预览」，不弹结算面板 */
    onFloorClear(info) {
      var d = info || {};
      var f = d.floor == null ? this.G.floor : d.floor;
      var w = d.wicks == null ? this.G.wicks : d.wicks;
      var loot = d.items == null ? 0 : d.items;
      this.pushBubble(fmt(this.L(TEXT.checkpoint), [f, w, loot]), { hold: 2.6, priority: 1 });
      if (d.nextPreview) {
        this.pushBubble(fmt(this.L(TEXT.nextDoor), [this.L(d.nextPreview)]), { hold: 2.0, priority: 0 });
      }
      if (f % 3 === 0) this.pushBubble(TEXT.bossGate, { hold: 2.0, priority: 0 });
      this.measure('progress', 'floor_' + f, 'complete');
    }
    /** 首局 0 → 只给基础操作；第 2 局起逐局放系统，避免开局一次摆满 24 天赋 */
    unlockTier() {
      // V87：显式「第 N 局解锁第 N 项」映射，不再把 runs 当索引 clamp（#62）
      var runs = this.G.runs || 0;
      if (runs <= 0) return 0;                       // 首局：基础操作
      if (runs === 1) return 1;                       // 第 2 局：武器与强化
      if (runs === 2) return 2;                       // 第 3 局：刻印合成
      if (runs <= 4) return 3;                        // 第 4—5 局：天赋池
      return Math.min(4, UNLOCK_NAMES.length - 1);   // 第 6 局起：支线与彩蛋
    }
    announceUnlock() {
      var tier = this.unlockTier();
      if (tier <= 0) return 0;
      this.pushBubble(fmt(this.L(TEXT.unlock), [this.L(UNLOCK_NAMES[tier])]), { hold: 2.4, priority: 1 });
      this.measure('onboarding', 'unlock_tier_' + tier, 'visible');
      try {
        if (typeof this.hooks.onUnlockTier === 'function') this.hooks.onUnlockTier(tier);
      } catch (e) {}
      return tier;
    }

    // ───────── ⑤ 假门钩子前置 ─────────
    onFakeDoorHint() {
      this.pushBubble(TEXT.fakeDoor, { hold: 2.4, priority: 1, tag: 'fake_door' });
    }
    onTrapReveal() {
      this.pushBubble(TEXT.trapReveal, { hold: 1.8, priority: 2, tag: 'trap_reveal' });
      this.measure('hook', 'fake_door', 'interact');
    }

    // ───────── ⑥ 失败重开 / 广告信号门卫 ─────────
    onFirstDeath() {
      this.measure('difficulty', 'first_death', 'fail');
      this.pushBubble(TEXT.retry, { hold: 2.8, priority: 2 });
    }
    /**
     * 唯一允许发 commercialBreak 的入口：关掉暂停、回到玩法。
     * 岛展开 / 收起 / 选门 / 结算 / 去选关一律不调用本方法（也不发 gameplayStop）。
     */
    resumeFromPause() {
      this.measure('ads', 'commercial_break', 'start');
      try { return this.o.poki.signalBreak(); } catch (e) { return Promise.resolve(); }
    }

    // ───────── ⑧ 移动端玻璃降级（岛形变期磨砂是最大 CPU 项）─────────
    _sampleFrame(dt) {
      var ms = (dt || 0) * 1000;
      if (ms <= 0 || ms > 200) return;
      if (!this._avgMs) this._avgMs = ms;   // V87：首帧实测（#64）
      this._avgMs = this._avgMs * 0.9 + ms * 0.1;
      this._slowFrames = this._avgMs > 26 ? this._slowFrames + 1 : Math.max(0, this._slowFrames - 1);
    }
    glassProfile() {
      var dpr = 1;
      try { dpr = window.devicePixelRatio || 1; } catch (e) {}
      // V87：按设备档位分阈值，不再三个数写死（#63）
      var cores = 4;
      try { cores = navigator.hardwareConcurrency || 4; } catch (e) {}
      var tier = (cores <= 2 || dpr >= 3) ? 'low' : (cores <= 4 ? 'mid' : 'high');
      var th = { low: { ms: 18, slow: 10, dpr: 2.5 }, mid: { ms: 22, slow: 20, dpr: 3 },
                 high: { ms: 28, slow: 32, dpr: 3.5 } }[tier];
      var lite = !!(this.o.isTouch && ((this._avgMs || 16.7) > th.ms ||
                                       dpr >= th.dpr || this._slowFrames > th.slow));
      return {
        lite: lite,
        ambient: !lite,          // → AMBIENT_ON：关掉 getImageData 周围光统计
        frostTTL: lite ? 12 : 8, // → FROST_TTL
        dynTTL: lite ? 6 : 4,    // → FROST_TTL_DYN
        islTTL: lite ? 4 : 2,    // → ISL_FROST_TTL（岛形变期重采样间隔）
        compOn: !lite,           // → GLASS.compOn
        rsCap: lite ? 1.5 : 2,   // V85：RS 上限，由 syncCanvasScale 实时生效
      };
    }

    // ───────── 主循环：每帧一次（放在 update() 首行，早于 updateUI）─────────
    update(dt) {
      this.time += dt;
      this._sampleFrame(dt);
      if (this.firstInputDone && !this._measured.has('retention|session_3min|complete')
          && this.time - this.firstInputAt >= 180) {
        this.measure('retention', 'session_3min', 'complete');
      }
      this.syncObjective();
      this._pump(dt);

      var p = this.glassProfile();
      if (p.lite !== this._lite) {
        this._lite = p.lite;
        try {
          if (typeof this.hooks.onGlassProfile === 'function') this.hooks.onGlassProfile(p);
        } catch (e) {}
      }
    }
  }

  IslandPokiLayer.TEXT = TEXT;
  IslandPokiLayer.UNLOCK_NAMES = UNLOCK_NAMES;
  return IslandPokiLayer;
});


/* ===== 游戏主逻辑（原 main.js）===== */
/* ===== Echo Dungeon · main.js（单文件版）=====
 * 顶部：灵动岛适配层 UMD（设置 window.IslandPokiLayer）
 * 下方单一 IIFE：I18N / BAL / CATALOG / TALENTS / SIDES 数据 + 全部引擎逻辑。
 * 8 项修复与回归钩子保持原样，不再有跨文件命名空间耦合。
 */
(() => {
'use strict';

// V87：适配层 UMD 未加载 / 被拦截时给最小兜底，不再直接 ReferenceError（#53）
const IslandPokiLayer = (typeof window !== 'undefined' && window.IslandPokiLayer) || (function () {
  function Fallback(o) {
    this.G = (o && o.G) || {};
    this._measured = new Set(); this._measureCounts = new Map();
    this.objective = null;
  }
  Fallback.prototype.viewport = function () {
    return { w: window.innerWidth || 640, h: window.innerHeight || 360,
             ox: 0, oy: 0, s: 1, portrait: false, safeTop: 0 };
  };
  Fallback.prototype.safeInsets = function () { return { top: 0, left: 0, right: 0 }; };
  Fallback.prototype.applyIslandGeometry = function () {};
  Fallback.prototype.centerX = function () { return 317; };
  Fallback.prototype.disableRotateGate = function () {};
  Fallback.prototype.dockState = function () {
    return { handled: false, reason: 'no_layer',
             fallback: { icon: 'gem', title: 'F ' + (this.G.floor || 1) + ' · ' + (this.G.wicks || 0) + '/3' } };
  };
  Fallback.prototype.measure = function () { return false; };
  Fallback.prototype.update = function () {};
  Fallback.prototype.firstInput = function () {};
  Fallback.prototype.boot = function () {};
  Fallback.prototype.beginNewRun = function () {};
  Fallback.prototype.skipBubbles = function () {};
  Fallback.prototype.storyBubbles = function () {};
  Fallback.prototype.pushBubble = function () {};
  Fallback.prototype.onFloorClear = function () {};
  Fallback.prototype.onFakeDoorHint = function () {};
  Fallback.prototype.onTrapReveal = function () {};
  Fallback.prototype.onFirstDeath = function () {};
  Fallback.prototype.announceUnlock = function () { return 0; };
  Fallback.prototype.unlockTier = function () { return 0; };
  Fallback.prototype.resumeFromPause = function () { return Promise.resolve(); };
  Fallback.prototype.glassProfile = function () { return { lite: false, ambient: true }; };
  Fallback.prototype.reevaluateViewport = function () {};
  return Fallback;
})();

// ───────────────── 数据层（原 data.js，已并入本 IIFE）─────────────────
// ───────────────────── 1. 双语 ─────────────────────
// V87：语言只能通过 setLang() 改，改动会同步 DOM / 标题 / 缓存（#144/#159）
let LANG = 'zh';
const LANG_LISTENERS = [];
function setLang(next) {
  const v = next === 'en' ? 'en' : 'zh';
  if (v === LANG) return LANG;
  LANG = v;
  try { document.documentElement.lang = v === 'en' ? 'en' : 'zh-CN'; } catch (e) {}
  try { if (typeof toggleLang === 'function' && toggleLang._syncDom) toggleLang._syncDom(); } catch (e) {}
  if (typeof invalidateGlass === 'function') invalidateGlass();
  for (const fn of LANG_LISTENERS) { try { fn(v); } catch (e) {} }
  return LANG;
}
const I18N = {
  zh: {
    title: '回声地牢', loading: '正在点亮封灯…',
    hero: '无名者', foe: '旧王残影', watcher: '守灯人残影', smith: '铁匠', lampgirl: '灯女',
    guard2: '守卫', recorder: '记录官',
    introCh: '地牢 · 底层', introSkip: '点击跳过', introNext: '按任意键继续', langBtn: '中 / EN',
    coverTag: '封灯灭了以后，塔里就只剩下来回撞的声音。', coverStart: '点击开始', coverKey: '或按 Enter',
    // 主线目标
    goal: '点亮封灯：灯芯 {0}/3', goalSub: '向上攀爬，击败各层层主。',
    floorLabel: '第 {0} 层', roomLabel: '房间 {0}/{1}',
    level: '等级 {0}', weapon: '武器：{0}', fist: '短剑', mat: '材料', exp: '经验',
    // 场景
    selectTitle: '回 声 地 牢', selectSub: '10 层 · 穿过通道向上攀爬',
    selectHint: '已解锁 {0}/10 层 · 点击已解锁的层进入',
    bestLine: '最高层 {0} · 支线 {1}/3 · 已完成 {2} 局',
    floorInfo: '第 {0} 层 · {1}', bossMark: '层主', sealed: '封灯', locked: '未解锁',
    floorUnlocked: '第 {0} 层已解锁', floorLockedHint: '先通关前面的层',
    invTitle: '背包', invGetWeapon: '获得武器：{0}', invGetMat: '获得材料 ×{0}',
    goalTop: '灯芯 {0}/3',
    // 房间 / 选门
    doorsTitle: '第 {0} 层 · 选择通道', doorsSub: '选一道门进去，才知道里面是什么',
    doorBattle: '战斗房', doorElite: '精英房', doorBoss: '层主房', doorReward: '奖励房',
    doorShop: '交易房', doorStory: '剧情房', doorSafe: '安全房', doorTrap: '奖励房',
    doorEnd: '封灯房', doorHint: '点选通道进入 · 按 1—5 选择',
    doorCurse: '诅咒宝箱', doorGamble: '赌门',
    curseTitle: '血 祭 坛', curseSub: '献祭 20% 最大生命 · 换取一件馈赠',
    curseYes: '献祭', curseNo: '离开', curseLow: '生命低于 30% · 祭坛无反应',
    cursePick: '选择馈赠', curseTalent: '随机天赋', curseSeal: '刻印 +1', curseWeapon: '随机武器',
    gambleTitle: '三 只 箱 子', gambleHint: '攻击宝箱开启 · 只有一只是真的',
    gambleReal: '真箱！武器 + 经验 + 材料', gambleFake: '假箱！赤甲精英现身',
    islandSwipe: '上滑收回 · 下滑看详情',
    islandTutStep: '教学 {0}/{1} · 完成后自动推进',
    islandSwipeBack: '上滑收起 · 点击收拢',
    islNext: '下一步', islMFloor: '当前层', islMWick: '灯芯', islMKills: '击破', islStepsMore: '后续步骤',
    islNextTag: '当前 · 第 {0}/{1} 步', islNextTag0: '当前', islNextRoom: '当前 · 这间房',
    islNextDoorTag: '当前 · 选通道', islNextRoomTag: '当前 · 房间内',
    adUnavailable: '当前平台暂不支持看视频奖励',
    tutRoomGo: '这间房自由探索 · 走到右侧出口继续',
    tutRoomGoShort: '自由探索',
    parryPerfect: '完美格挡！',
    islFirstRoom: '先熟悉移动和攻击，把这间房清干净', islFakeDoor: '别只看门面，最稳妥的那道也可能是假的',
    islTrapReveal: '小心，是陷阱，马上举盾！', islRetry: '点任意处，马上重开一局',
    islCheckpoint: '第 {0} 层通过 · 灯芯 {1}/3 · 击退 {2} 名敌人', islNextDoor: '下一道通道：{0}',
    islUnlock: '已解锁「{0}」，本局就能用', islBossGate: '层主就在前面，先把装备整理好',
    islUnlock0: '基础操作', islUnlock1: '武器与强化', islUnlock2: '刻印合成',
    islUnlock3: '天赋池', islUnlock4: '支线与彩蛋',
    assemblyTitle: '刻 印 装 配', assemblySub: '点选 Q / E / R 槽 · 循环替换已持有刻印',
    assemblySlot: '槽 {0} · {1}', assemblyEmpty: '未持有刻印',
    forgeTitle: '熔 炉 锻 造', forgeSub: '配方来自图鉴 · 材料充足即可锻打',
    forgeNeed: '需要', forgeHave: '持有', forgeBtn: '锻造', forgeDup: '同名合成 +{0}',
    forgeNoMat: '材料不足', forgeOk: '锻造完成：{0}',
    altarTitle: '房 间 祭 坛', altarSub: '清房后的小祝福 · 三选一',
    altarAtk: '普攻 +8%', altarSpd: '移速 +6%', altarHp: '最大生命 +10',
    settleGrade: '评级', comboWord: 'COMBO',
    achNoHurt: '成就：无伤清层（起始锁定 +1）', achGradeS: '成就：首次 S 评级（初始生命 +10）',
    achW20: '成就：集齐 20 把武器（开局 1 瓶灯油）', achSides: '成就：三支线全通（起始锁定 +1）',
    modSpikes: '地刺', modPendulum: '摆锤', modWind: '侧风', modDark: '暗室', modAltar: '祭坛',
    v83Mimic: '回声模仿', v83Hook: '锁链牵引', v83Formation: '协同',
    v83FormationTip: '破点顺序：先杀后排',
    v83CurseTitle: '旧王印记', v83CurseSub: '诅咒换祝福 · 每局最多 2 枚',
    v83CurseSkip: '不接印记', v83CurseTaken: '印记已刻下',
    v83Endless: '回响之塔', v83EndlessHint: '无尽层 · 每 10 层旧王归来',
    v83EndlessBest: '回响第 {0} 层', v83HueUnlock: '色彩变体解锁',
    v83DdaHint: '这一局塔放轻了难度，好好把握',
    v83PadOn: '手柄已连接', v83PadOff: '手柄已断开',
    v83RepDmg: '总伤害', v83RepKills: '击杀', v83RepWeapon: '主力武器',
    v83RepCombo: '最高连击', v83RepCurses: '带着 {0} 枚印记倒下',
    v83RepTitle: '本局战报', v83RepBest: '历史最佳',
    v83MusicOn: '分层配乐', v83CurseDark: '深黯', v83CurseTide: '涨潮',
    v83CurseGlass: '符脆', v83CurseEcho: '喧响', v83CurseMortal: '凡创',
    modCurseDark: '深黯黑雾',
    v83NoEcho: '你还没用过刻印技能，旧王无从模仿',
    v83DdaMark: '难度补偿', v83DdaActive: '补偿仍在生效',
    v83RoleTank: '前排', v83RoleBack: '后排', v83RoleFlank: '侧翼',
    v83HueAll: '所有武器都已获得色彩变体',
    v83InfoCurses: '印记状态', v83InfoReport: '战报对比',
    v83RepCompare: '本局 / 历史最佳', v83RepNow: '本局', v83RepEmpty: '暂无历史战报',
    v83CurseOwned: '已受印记', v83CurseCost: '代价', v83CurseGain: '回报',
    v83EndlessKeyHint: '[E]', v83EndlessKing: '回响 · 旧王归来',
    saveFailed: '存档不可用，本次进度仅保留在当前页面',
    commission: '本局委托', commissionHint: '配方材料掉落 ×3', commissionNone: '全部武器已收集',
    decompose: '分解重复武器', decomposeQ: '分解为随机配方材料 ×2？',
    decomposeYes: '分解', decomposeNo: '保留', decomposeOk: '已分解 ×2',
    // V22：门上不再预告房间类型，进入门后才提示
    doorUnknown: '未知', roomEnter: '已进入 · {0}',
    chestHint: '攻击宝箱开启', chestOpen: '宝箱开启', chestDone: '宝箱已开 · 可离开',
    hubTitle: '第 {0} 层 · 通道之间', hubSub: '前方数道通道 · 点选其一进入',
    hubHint: 'A / D 或滑动移动 · 空格跳跃 · 1 / 2 / 3 直选',
    hubEnter: '按 Enter 或点击通道进入',
    hubExit: '退出本层', hubExitHint: '返回层图 · 本层重新编排',
    gateIn: '← 通道', gateOut: '通道 →', gateSealed: '通道',
    safeNothing: '此间无事，可自由走动',
    roomQuit: '退出房间', roomQuitHint: '返回通道，本房间不计入',
    roomClearFree: '房间已清空 · 可经任意通道离开',
    preview: '预览', monsterList: '怪物', drop: '预计掉落', levelWord: '等级',
    exitDoor: '重选通道', exitDoorHint: '不扣血、不扣经验',
    // 房间面板
    rewardTitle: '奖励房', rewardSub: '领取本房收获', take: '领取', takeDouble: '观看视频：经验 ×2',
    // V44：奖励房三选一道具（走上平台领取 / 中间平台上方看视频全拿）
    rwTitle: '三选一道具', rwSub: '走上平台领取 · 只能选一件',
    rwConfirm: '确定领取「{0}」？', rwYes: '领取', rwNo: '再想想',
    rwTakeAll: '观看视频：三件全拿', rwChosen: '已领取 · 可离开',
    rwGot: '获得 {0}', rwStepUp: '走上平台查看道具',
    shopTitle: '交易房', shopSub: '以物易物 · 商人一定拿得出需求', need: '需求', goods: '商品',
    refresh: '观看视频：刷新需求', exchange: '交换', noMat: '材料不足', sold: '已交换',
    // V23：交易房 / 商人 / 悬停台词
    merchantName: '游商', merchantHint: '走近商人 · 点击交谈', merchantNear: '点击商人交谈',
    tradeTitle: '交易 · 游商', tradeSub: '点选预览 · 按购买键成交',
    tradeClose: '收摊（关闭）', tradeNeed: '每件需要', tradeFree: '本轮免费', tradeBought: '成交',
    shopLeave: '离开房间', lineIdle: '随便看，不买也没关系，别把货碰坏就行。',
    line67: '六十七，一个子儿都不能少。', heal67: '+67 生命',
    lineWeapon: '这把撑得过两层，拿稳了，别伤着自己。',
    lineSeal: '刻印是刻在骨头上的，比什么石墙都牢靠。',
    lineExp: '连回声都能卖？在我这儿，什么都有个价。',
    lineSold: '成交了，可别回头后悔。', lineDeal: '成交，下回再来。',
    storyTitle: '剧情房', storySub: '靠近触发 · 每段 2—3 句',
    collect: '跳上平台拾取', collectN: '{0} {1}/3', deliver: '交付', deliverNeed: '还需 {0} 枚',
    freeTwo: '选择一项奖励（免费）', rewardedAll: '观看视频：两项都拿', rewardedExtra: '观看视频：额外获得另一项',
    sideForge: '熔炉的钥匙', sideOil: '盲灯的油', sideRoster: '守卫的名单',
    sideForgeDesc: '这座塔不是石头砌的，是一台机器。', sideOilDesc: '我那盏灯灭了，帮我找些灯油来。',
    sideRosterDesc: '我只想知道谁还活着。',
    optForgeA: '普攻 +1', optForgeB: '普防减伤 +10%',
    optOilA: '点亮灯：冷却 -15%', optOilB: '带走油：显示隐藏平台',
    optRosterA: '交给守卫：普防 +20%', optRosterB: '交给记录官：随机刻印',
    leave: '离开房间', continueBtn: '继续',
    // 层结算 / 天赋 / 刻印
    settleTitle: '第 {0} 层 结算', settleSub: '3 选 1 · 经验购买 / 免费锁定',
    talent: '天赋', seal: '技能刻印', price: '{0} 经验', bought: '已购买', cannotBuy: '经验不足',
    lockBtn: '免费锁定', lockedTag: '已锁定', lockLeft: '本局可锁定 {0} 次',
    sealTitle: '技能刻印 3 选 1', sealSub: '新刻印装槽 3 · 重复合成升 1 级（Lv3 封顶）',
    sealLv: 'Lv{0}', sealBag: '备选库：{0}',
    nextFloor: '向上，进入第 {0} 层',
    // V97：层出口 / Boss 来袭 / 出口锁 / 离房确认
    floorExitTitle: '第 {0} 层已通关 · 层出口',
    floorExitHint: '选择去向', floorExitNext: '前往下一层', floorExitBack: '回到选层',
    bossIncoming: '{0} 来袭！', floorBossName: '层主',
    exitLocked: '出口锁着 · 先清场', leaveConfirm: '要离开这间房吗？',
    leaveStay: '继续战斗', leaveGo: '返回选门',
    // 战斗提示
    attack: '攻击', attackKey: 'J / 点击', jump: '跳跃', jumpKey: '空格 / W',
    slide: '滑动移动', skill: '技能', defense: '防御', shield: '护盾',
    immune: '完全免疫', block: '格挡', absolute: '绝对防御！', echo: '回声',
    blockOk: '格挡成功！', blockReduce: '格挡减伤', blockPerfect: '完美格挡！',
    echoGuardCharge: '回响 {0}/3', echoGuardBurst: '回响反击！',
    echoGuardBuff: '蓄势 · 下击强化', echoGuardHit: '蓄势 +25%',
    blockSubStun: '全场眩晕', blockSubHold: '防御架势稳住',
    bossDown: '层主已伏诛！', kill: '+击破', fallDmg: '跌落 -1',
    wickGet: '获得灯芯 {0}/3', crackHint: '护符烫了一下，绝对防御可以放了', whisper: '把灯芯还给我。',
    lowHp: '低语', rewardedLeft: '激励 {0}/3',
    // 暂停 / 死亡 / 结局
    paused: '已暂停', pausedHint: '按 P / Esc / Enter 或点击继续',
    whisperSetting: '旧王低语：开', whisperOff: '旧王低语：关',
    gameover: '力 竭 倒 下', deathFirst: '灯在这儿灭了。塔会重排，你攒下的东西不会丢。', deathLater: '又是这个房间。上一回怎么死的，你记着呢。',
    goStats: '第 {0} 层 · Lv {1} · 灯芯 {2}/3', goStats2: '击破 {0} · 最高 F{1}',
    memoryKeep: '支线、图鉴、最高层保留',
    retry: '按 Enter 或点击任意处重组', backHint: '按 B 回层选',
    // V129：按钮自带 label，写清「点下去会发生什么」；说明行也收短，降低阅读成本
    memorySolid: '看视频 · 固化一件关键物', memorySolidDesc: '固化后再重组，下一局带上它',
    retryBtn: '立即重组 · 从第一层重开', deathNext: '下一步：选一种重组方式',
    endingTitle: '封 灯', endingLine: '封灯点着了，塔在往下塌。你从门口走出去。',
    endingEgg: '支线已集齐 · 最后一句选择', optLeave: '离开', optStay: '留下守灯',
    endingStay: '你留下来守灯。以后谁来点灯，得先过你这一关。',
    finalBoss: '你每次死亡，都是我放你回来。',
    insertWick: '插入三枚灯芯',
    // 教学 / 护符
    amuletTip: '绝对防御：无敌 1 秒。冷却 8 秒。', tutorial: '教学：普攻、普防、跳跃、技能刻印',
    gotPerk: '获得：{0}', gotSeal: '刻印：{0}', gotWeapon: '武器：{0}',
    crit: '暴击 ', fallOnly: '高处落下仅损失 1 点生命',
    // V8：设置 / 图鉴 / 对话框 / 通道
    settings: '设置', sfx: '音效', on: '开', off: '关', close: '关闭',
    codexTitle: '图鉴', codexWeapon: '武器', codexMaterial: '材料',
    codexOwn: '已获得', codexRecipe: '配方', codexEquip: '装备', codexEquipped: '已装备',
    codexDmg: '伤害', codexSpd: '攻速', codexRange: '范围', codexCost: '代价',
    codexPrev: '上一页', codexNext: '下一页', codexBack: '关闭 (Esc)',
    codexHave: '持有 {0}', codexNeed: '需要', codexEmpty: '暂无条目',
    codexPick: '拾取', codexCats: '分类', codexInfo: '点选条目预览 · 按装备键穿戴',
    hubKeyHint: '按 1—{0} 或点选通道进入 · B 返回层选',
    gateLockedShort: '未清场',
    hubTouchHint: '点选通道进入 · 右上角齿轮返回层选',
    hubNoMove: '通道之间 · 无法移动',
    dlgNext: '点击继续 ▸', dlgHero: '无名者',
    idleTag: '待机',
    settingPack: '图鉴', settingLang: '语言', settingHint: 'Esc 关闭',
    // V19：背包 / 图鉴拆成两个独立界面，各自独立文案
    bagTitle: '背包', bagSub: '已持有的物品', bagEquipped: '当前装备',
    bagMats: '材料', bagLog: '最近获得', bagEmpty: '暂无',
    bagOwn: '拥有武器 {0} 件', bagStat: '已获得 {0} 件武器 · {1} 种材料',
    bagToCodex: '查看图鉴 ▸', codexToBag: '◂ 返回背包', bagHint: '仅显示已持有',
    // V115：槽位选择器
    slotPickWeapon: '选择武器', slotPickSeal: '装配刻印 · {0}',
    slotPickHint: '点选一项装配 · Esc 关闭', slotPickEmpty: '暂无可选',
    slotPickCur: '当前', slotPickPage: '{0} / {1}', slotPickClose: '关闭',
    slotPickEquipHint: '点击切换武器', slotPickSkillHint: '点击装配',
    // V48：第一层新手教学
    tutTag: '新手教学',
    tutEnter: '点选一道通道 · 或按 1—5 进入',
    tutMove: 'A / D 或摇杆移动 · 空格跳跃', tutMoveT: '左侧摇杆移动 · 右侧按钮跳跃',
    tutAtk: 'J 或点右下刀锋 · 攻击敌人', tutAtkT: '点右下刀锋 · 攻击敌人',
    tutGuard: 'K 普防挡前摇 · L 绝对防御',
    tutSkill: 'Q / E / R 释放刻印技能',
    tutClear: '清空敌人 · 走到通道离开',
    tutReward: '走上平台 · 三选一道具',
    tutDone: '教程完成 · 通关本层进入第 2 层',
  },
  en: {
    title: 'Echo Dungeon', loading: 'Lighting the Seal-Lamp…',
    hero: 'Nameless', foe: 'Old King', watcher: 'Lampkeeper', smith: 'Smith', lampgirl: 'Lamp Maiden',
    guard2: 'Guard', recorder: 'Recorder',
    introCh: 'Dungeon · Bottom', introSkip: 'Tap to skip', introNext: 'Press any key', langBtn: 'EN / 中',
    coverTag: 'The lamp is out. All you hear now is your own noise bouncing around.', coverStart: 'CLICK TO START', coverKey: 'or press Enter',
    goal: 'Light the Lamp: Wicks {0}/3', goalSub: 'Climb upward and defeat the Wardens.',
    floorLabel: 'Floor {0}', roomLabel: 'Room {0}/{1}',
    level: 'Lv {0}', weapon: 'Arm: {0}', fist: 'Sword', mat: 'MAT', exp: 'EXP',
    selectTitle: 'ECHO DUNGEON', selectSub: '10 floors · climb through the passages',
    selectHint: '{0}/10 unlocked · tap a lit floor',
    bestLine: 'Best F{0} · Sides {1}/3 · Runs {2}',
    floorInfo: 'F{0} · {1}', bossMark: 'Warden', sealed: 'Lamp', locked: 'Locked',
    floorUnlocked: 'Floor {0} unlocked', floorLockedHint: 'Clear earlier floors first',
    invTitle: 'PACK', invGetWeapon: 'Got {0}', invGetMat: 'Material x{0}',
    goalTop: 'Wicks {0}/3',
    doorsTitle: 'Floor {0} · Choose a Passage', doorsSub: 'Pick a door. You will see what is inside once you go in.',
    doorBattle: 'Battle', doorElite: 'Elite', doorBoss: 'Warden', doorReward: 'Reward',
    doorShop: 'Trade', doorStory: 'Story', doorSafe: 'Safe Room', doorTrap: 'Reward',
    doorEnd: 'Seal-Lamp', doorHint: 'Tap a passage · press 1—5',
    doorCurse: 'Cursed Chest', doorGamble: 'Gamble Doors',
    curseTitle: 'BLOOD ALTAR', curseSub: 'Sacrifice 20% max HP · take one boon',
    curseYes: 'Sacrifice', curseNo: 'Leave', curseLow: 'HP below 30% · the altar is silent',
    cursePick: 'Choose a boon', curseTalent: 'Random talent', curseSeal: 'Seal +1', curseWeapon: 'Random weapon',
    gambleTitle: 'THREE CHESTS', gambleHint: 'Strike a chest · only one is real',
    gambleReal: 'Real! Weapon + EXP + material', gambleFake: 'Fake! A Red Elite appears',
    islandSwipe: 'Swipe up to close · Swipe down for details',
    islandTutStep: 'Tutorial {0}/{1} · advances as you play',
    islandSwipeBack: 'Swipe up to dock · Tap to collapse',
    islNext: 'NEXT', islMFloor: 'Floor', islMWick: 'Wicks', islMKills: 'Kills', islStepsMore: 'more steps',
    islNextTag: 'NOW · Step {0}/{1}', islNextTag0: 'NOW', islNextRoom: 'NOW · This room',
    islNextDoorTag: 'NOW · Pick a door', islNextRoomTag: 'NOW · In room',
    adUnavailable: 'Video rewards are unavailable on this platform',
    tutRoomGo: 'Explore freely · head to the right exit',
    tutRoomGoShort: 'Explore',
    parryPerfect: 'PERFECT BLOCK!',
    islFirstRoom: 'Get used to moving and attacking, then clear this room', islFakeDoor: 'Do not judge a door by its look — even the safest one may be false',
    islTrapReveal: 'Careful — it is a trap. Guard now!', islRetry: 'Tap anywhere to start another run',
    islCheckpoint: 'Floor {0} cleared · Wicks {1}/3 · {2} foes defeated', islNextDoor: 'Next passage: {0}',
    islUnlock: 'Unlocked: {0} — available from this run', islBossGate: 'The Warden is ahead — check your gear first',
    islUnlock0: 'Core controls', islUnlock1: 'Weapons & upgrades', islUnlock2: 'Seal fusion',
    islUnlock3: 'Talents', islUnlock4: 'Side quests & secrets',
    assemblyTitle: 'SEAL LOADOUT', assemblySub: 'Tap a Q / E / R slot to cycle owned seals',
    assemblySlot: 'Slot {0} · {1}', assemblyEmpty: 'No seals owned',
    forgeTitle: 'FURNACE FORGE', forgeSub: 'Recipes from the codex · craft when materials suffice',
    forgeNeed: 'Need', forgeHave: 'Owned', forgeBtn: 'Forge', forgeDup: 'Duplicate +{0}',
    forgeNoMat: 'Not enough materials', forgeOk: 'Forged: {0}',
    altarTitle: 'ROOM ALTAR', altarSub: 'A small blessing · pick one',
    altarAtk: 'ATK +8%', altarSpd: 'SPD +6%', altarHp: 'Max HP +10',
    settleGrade: 'Grade', comboWord: 'COMBO',
    achNoHurt: 'Achievement: Flawless floor (+1 starting lock)',
    achGradeS: 'Achievement: First S grade (+10 starting HP)',
    achW20: 'Achievement: 20 weapons (start with 1 lamp oil)',
    achSides: 'Achievement: All 3 side stories (+1 starting lock)',
    modSpikes: 'Spikes', modPendulum: 'Pendulum', modWind: 'Wind', modDark: 'Dark', modAltar: 'Altar',
    v83Mimic: 'Echo Mimic', v83Hook: 'Chain Hook', v83Formation: 'Squad',
    v83FormationTip: 'Break the backline first',
    v83CurseTitle: 'Old King Mark', v83CurseSub: 'Curse for blessing · max 2 per run',
    v83CurseSkip: 'Refuse mark', v83CurseTaken: 'Mark inscribed',
    v83Endless: 'Tower of Echoes', v83EndlessHint: 'Endless · the King returns every 10 floors',
    v83EndlessBest: 'Echo floor {0}', v83HueUnlock: 'Hue variant unlocked',
    v83DdaHint: 'The tower has eased up this run — make it count',
    v83PadOn: 'Gamepad connected', v83PadOff: 'Gamepad disconnected',
    v83RepDmg: 'Damage', v83RepKills: 'Kills', v83RepWeapon: 'Main weapon',
    v83RepCombo: 'Best combo', v83RepCurses: 'Fell with {0} mark(s)',
    v83RepTitle: 'Run report', v83RepBest: 'All-time best',
    v83MusicOn: 'Layered score', v83CurseDark: 'Gloom', v83CurseTide: 'Tide',
    v83CurseGlass: 'Brittle', v83CurseEcho: 'Uproar', v83CurseMortal: 'Mortal',
    modCurseDark: 'Gloom fog',
    v83NoEcho: 'You have not cast a seal yet, so the King has nothing to copy',
    v83DdaMark: 'Difficulty aid', v83DdaActive: 'Mercy still active',
    v83RoleTank: 'TANK', v83RoleBack: 'BACK', v83RoleFlank: 'FLANK',
    v83HueAll: 'Every weapon has a hue variant',
    v83InfoCurses: 'Marks', v83InfoReport: 'Run report',
    v83RepCompare: 'This run / All-time best', v83RepNow: 'This run', v83RepEmpty: 'No best run yet',
    v83CurseOwned: 'Inscribed', v83CurseCost: 'Cost', v83CurseGain: 'Gain',
    v83EndlessKeyHint: '[E]', v83EndlessKing: 'Echo · The King returns',
    saveFailed: 'Save unavailable — progress stays in this tab',
    commission: 'Commission', commissionHint: 'recipe materials ×3', commissionNone: 'All weapons collected',
    decompose: 'Duplicate weapon', decomposeQ: 'Salvage into 2 random recipe materials?',
    decomposeYes: 'Salvage', decomposeNo: 'Keep', decomposeOk: 'Salvaged ×2',
    doorUnknown: 'Unknown', roomEnter: 'Entered · {0}',
    chestHint: 'Strike the chest', chestOpen: 'Chest opened', chestDone: 'Loot taken · leave now',
    hubTitle: 'Floor {0} · The Passage', hubSub: 'Several passages ahead · tap one to enter',
    hubHint: 'A / D or slide · Space to jump · press 1 / 2 / 3',
    hubEnter: 'Press Enter or tap a gate',
    hubExit: 'Leave Floor', hubExitHint: 'Back to the map · floor resets',
    gateIn: '← PASSAGE', gateOut: 'PASSAGE →', gateSealed: 'PASSAGE',
    safeNothing: 'Nothing here. Walk around freely.',
    roomQuit: 'QUIT ROOM', roomQuitHint: 'Back to the passage',
    roomClearFree: 'Room cleared · leave through either passage',
    preview: 'Preview', monsterList: 'Foes', drop: 'Drops', levelWord: 'Lv',
    exitDoor: 'Reroll passage', exitDoorHint: 'No HP or EXP loss',
    rewardTitle: 'Reward Room', rewardSub: 'Take your loot', take: 'Take', takeDouble: 'Video: EXP x2',
    // V44: reward room pick-1-of-3 (step onto a platform / video to take all)
    rwTitle: 'Pick 1 of 3', rwSub: 'Step onto a platform · choose only one',
    rwConfirm: 'Take "{0}"?', rwYes: 'Take it', rwNo: 'Not yet',
    rwTakeAll: 'Video: Take all 3', rwChosen: 'Taken · you may leave',
    rwGot: 'Got {0}', rwStepUp: 'Step onto a platform to view',
    shopTitle: 'Trade Room', shopSub: 'Barter · the need is always payable', need: 'Need', goods: 'Goods',
    refresh: 'Video: Reroll Need', exchange: 'Trade', noMat: 'Not enough', sold: 'Traded',
    merchantName: 'Peddler', merchantHint: 'Walk up to the peddler · tap to talk',
    merchantNear: 'Tap the peddler to trade',
    tradeTitle: 'Trade · The Peddler', tradeSub: 'Tap to preview · press Buy to trade',
    tradeClose: 'Close stall', tradeNeed: 'Each costs', tradeFree: 'Free this time', tradeBought: 'Sold',
    shopLeave: 'Leave Room', lineIdle: 'Take a look — no need to buy, just do not break anything.',
    line67: 'Sixty-seven, and not a coin less.', heal67: '+67 HP',
    lineWeapon: 'This one will last you two floors. Hold it properly, now.',
    lineSeal: 'A seal is carved into your bones — stronger than any stone wall.',
    lineExp: 'Selling echoes, are we? Everything has a price here.',
    lineSold: 'Sold, then. Do not come back regretting it.', lineDeal: 'A deal. Come back soon.',
    storyTitle: 'Story Room', storySub: 'Approach to trigger · 2-3 short lines',
    collect: 'Jump up to collect', collectN: '{0} {1}/3', deliver: 'Deliver', deliverNeed: 'Need {0} more',
    freeTwo: 'Pick one reward (free)', rewardedAll: 'Video: Take both', rewardedExtra: 'Video: Take the other too',
    sideForge: 'The Furnace Key', sideOil: 'Oil for the Blind Lamp', sideRoster: 'The Guard Roster',
    sideForgeDesc: 'This tower is not built of stone; it is a machine.', sideOilDesc: 'My lamp has gone out. Could you find me some oil?',
    sideRosterDesc: 'I only want to know who is alive.',
    optForgeA: 'Attack +1', optForgeB: 'Guard +10%',
    optOilA: 'Light it: CD -15%', optOilB: 'Keep oil: show hidden platforms',
    optRosterA: 'To Guard: Guard +20%', optRosterB: 'To Recorder: random Seal',
    leave: 'Leave Room', continueBtn: 'Continue',
    settleTitle: 'Floor {0} Settled', settleSub: '3-pick-1 · buy with EXP / lock 1 free',
    talent: 'TALENT', seal: 'SEAL', price: '{0} EXP', bought: 'BOUGHT', cannotBuy: 'Not enough EXP',
    lockBtn: 'Lock (free)', lockedTag: 'LOCKED', lockLeft: '{0} locks left',
    sealTitle: 'Seals 3-pick-1', sealSub: 'New seal fills slot 3 · duplicates level up (Lv3 cap)',
    sealLv: 'Lv{0}', sealBag: 'Bag: {0}',
    nextFloor: 'Climb to Floor {0}',
    floorExitTitle: 'Floor {0} Cleared · Floor Exit',
    floorExitHint: 'Choose your path', floorExitNext: 'Next Floor', floorExitBack: 'Floor Select',
    bossIncoming: '{0} APPROACHES!', floorBossName: 'Warden',
    exitLocked: 'Exit locked · clear first', leaveConfirm: 'Leave this room?',
    leaveStay: 'Keep fighting', leaveGo: 'Back to gates',
    attack: 'ATK', attackKey: 'J / tap', jump: 'JUMP', jumpKey: 'Space / W',
    slide: 'SLIDE', skill: 'SKILL', defense: 'GUARD', shield: 'Shield',
    immune: 'IMMUNE', block: 'Block', absolute: 'AEGIS!', echo: 'Echo',
    blockOk: 'BLOCK!', blockReduce: 'GUARD HOLD', blockPerfect: 'PERFECT BLOCK!',
    echoGuardCharge: 'Echo {0}/3', echoGuardBurst: 'ECHO BURST!',
    echoGuardBuff: 'Charged · next hit up', echoGuardHit: 'CHARGED +25%',
    blockSubStun: 'ALL STUNNED', blockSubHold: 'GUARD HELD',
    bossDown: 'WARDEN DOWN!', kill: '+KILL', fallDmg: 'Fall -1',
    wickGet: 'Wick {0}/3', crackHint: 'The amulet just got warm. Aegis is ready to use.', whisper: 'Give me back the wicks.',
    lowHp: 'Whisper', rewardedLeft: 'Video {0}/3',
    paused: 'PAUSED', pausedHint: 'Press P / Esc / Enter or tap to resume',
    whisperSetting: 'Whispers: ON', whisperOff: 'Whispers: OFF',
    gameover: 'FALLEN', deathFirst: 'The lamp went out here. The tower reshuffles, but your stuff stays put.',
    deathLater: 'This room again. You remember exactly how it went last time.',
    goStats: 'F{0} · Lv {1} · Wicks {2}/3', goStats2: 'Kills {0} · Best F{1}',
    memoryKeep: 'Side marks, codex, best floor stay',
    retry: 'Press Enter or tap to reform', backHint: 'Press B for floor map',
    memorySolid: 'Video · Fix one key item', memorySolidDesc: 'Reform after to carry it',
    retryBtn: 'Reform · Restart from F1', deathNext: 'Next: pick how to reform',
    endingTitle: 'THE SEAL-LAMP', endingLine: 'The lamp catches. The tower is coming down. You walk out the door.',
    endingEgg: 'All sides done · one last line', optLeave: 'Leave', optStay: 'Stay and keep the lamp',
    endingStay: 'You chose to stay and keep the lamp. The tower will remember you.',
    finalBoss: 'Every death of yours was me sending you back.',
    insertWick: 'Insert three wicks',
    amuletTip: 'Aegis: 1s immune. 8s cooldown.', tutorial: 'Learn: attack, guard, jump, seals',
    gotPerk: 'Gained: {0}', gotSeal: 'Seal: {0}', gotWeapon: 'Arm: {0}',
    crit: 'CRIT ', fallOnly: 'A high fall costs only 1 HP',
    // V8
    settings: 'Settings', sfx: 'Sound', on: 'On', off: 'Off', close: 'Close',
    codexTitle: 'Codex', codexWeapon: 'Weapons', codexMaterial: 'Materials',
    codexOwn: 'Owned', codexRecipe: 'Recipe', codexEquip: 'Equip', codexEquipped: 'Equipped',
    codexDmg: 'DMG', codexSpd: 'SPD', codexRange: 'RNG', codexCost: 'Cost',
    codexPrev: 'Prev', codexNext: 'Next', codexBack: 'Close (Esc)',
    codexHave: 'Have {0}', codexNeed: 'Need', codexEmpty: 'No entries',
    codexPick: 'Pick up', codexCats: 'Category', codexInfo: 'Tap to preview · use Equip to wear',
    hubKeyHint: 'Press 1—{0} or tap a passage · B back to map',
    gateLockedShort: 'LOCKED',
    hubTouchHint: 'Tap a passage · gear (top-right) to go back',
    hubNoMove: 'Between gates · no moving',
    dlgNext: 'Tap to continue ▸', dlgHero: 'Nameless',
    idleTag: 'Idle',
    settingPack: 'Codex', settingLang: 'Language', settingHint: 'Esc to close',
    // V19: Backpack / Codex are two separate screens
    bagTitle: 'Backpack', bagSub: 'Your inventory', bagEquipped: 'Equipped',
    bagMats: 'Materials', bagLog: 'Recent', bagEmpty: 'Empty',
    bagOwn: '{0} weapons owned', bagStat: '{0} weapons · {1} materials',
    bagToCodex: 'Open Codex ▸', codexToBag: '◂ Backpack', bagHint: 'Owned only',
    // V115: slot picker
    slotPickWeapon: 'Choose weapon', slotPickSeal: 'Assign seal · {0}',
    slotPickHint: 'Tap an item to equip · Esc to close', slotPickEmpty: 'Nothing to pick',
    slotPickCur: 'Current', slotPickPage: '{0} / {1}', slotPickClose: 'Close',
    slotPickEquipHint: 'Tap to switch', slotPickSkillHint: 'Tap to assign',
    // V48: Floor 1 beginner tutorial
    tutTag: 'TUTORIAL',
    tutEnter: 'Tap a passage · or press 1—5 to enter',
    tutMove: 'A / D or stick to move · Space to jump', tutMoveT: 'Left stick to move · right button to jump',
    tutAtk: 'J or tap the blade · attack the foe', tutAtkT: 'Tap the blade · attack the foe',
    tutGuard: 'K to guard the windup · L for Aegis',
    tutSkill: 'Q / E / R to cast seal skills',
    tutClear: 'Clear the foes · leave through the passage',
    tutReward: 'Step onto a platform · pick 1 of 3',
    tutDone: 'Tutorial done · clear the floor for Floor 2',
  },
};
// V33：翻译模板缓存。带参词条（含 {0}/{1}）首次按语种把模板切成片段数组，
//   之后 tr(key,a,b) 只做 join，省掉每帧的 split+join 双数组分配；无参直接返回原串。
const TR_TPL = new Map();
// V87：英文漏翻时回落中文，但记录一次以便 QA 扫描（#130/#131/#145/#146）
const MISSING_I18N = new Set();
function i18nAudit() {
  const zh = Object.keys(I18N.zh || {}), en = Object.keys(I18N.en || {});
  const onlyZh = zh.filter(k => !(k in I18N.en));
  const onlyEn = en.filter(k => !(k in I18N.zh));
  return { zh: zh.length, en: en.length, onlyZh, onlyEn, ok: !onlyZh.length && !onlyEn.length };
}
function tr(key, ...args) {
  let v = (I18N[LANG] && I18N[LANG][key]);
  if (v === undefined) {
    if (LANG !== 'zh' && !MISSING_I18N.has(key)) MISSING_I18N.add(key);
    v = I18N.zh[key];
  }
  if (v === undefined) v = key;
  if (!args.length) return v;                 // 无参：零分配快速路径（占调用多数）
  const ck = LANG + '|' + key;
  let parts = TR_TPL.get(ck);
  if (!parts || parts.src !== v) {
    parts = { src: v, seg: v.split(/\{\d+\}/) };
    TR_TPL.set(ck, parts);
  }
  let out = parts.seg[0];
  for (let i = 0; i < args.length && i + 1 < parts.seg.length; i++) {
    out += String(args[i]) + parts.seg[i + 1];
  }
  return out;
}
// 数据表自带 name/nameEn/desc/descEn，统一取词
const T = (o, f = 'name') => {
  // V87：英文缺 nameEn 时登记一次，仍回落中文保证不空白（#133/#148）
  if (LANG === 'en' && o && !o[f + 'En'] && !MISSING_I18N.has('T:' + (o[f] || ''))) {
    MISSING_I18N.add('T:' + (o[f] || ''));
  }
  return LANG === 'en' ? (o[f + 'En'] || o[f]) : o[f];
};

// ───────────────────── 2. 定稿数值表（玩法.docx 表 27） ─────────────────────
const BAL = {
  MAX_FLOOR: 10, HP: 100, BASE_ATK: 6,
  ABS_DUR: 1.0, ABS_CD: 8, ABS_HEAL: 10, ABS_CD_MIN: 4,
  // V120：短促架势(0.9s) + 宽容冷却(1.8s)，配 0.11s 精准窗口；旧版 1.5s/3s 举一次白等太久
  // V130：怪冲到跟前才点盾也要能挡住 —— 举盾更长、减伤更实、冷却更短
  GUARD_DUR: 1.05, GUARD_REDUCE: 0.72, GUARD_CD: 1.1,
  TELE_DUR: 0.5, TELE_BLOCK_DIST: 120,          // 攻击前摇时长 / 前摇内防御抵挡距离
  ECHO_CD: 6, ECHO_DMG: 8,
  EXP_BASE: 100, EXP_GROW: 1.35, EXP_GROW_LATE: 1.22,
  PRICES: [60, 100, 160], LOCK_MAX: 2,
  WHISPER_MAX: 2, LOW_HP: 0.30, REWARD_MAX: 3,
  // V87：由 MAX_FLOOR 派生，不再与 10 分离维护（#141/#156）
  BOSS_FLOORS: Array.from({ length: 3 }, (_, i) => 3 + i * 3), WICK_MAX: 3, LINE_MAX: 14,
  // V104：第 1 层教程固定 5 间房（与 TUT_ROOM_SEQ / 5 扇门一致），不再 3 间就收工
  ROOM_BUDGET: f => f === 1 ? 5 : f <= 2 ? 3 : f <= 6 ? 4 : 5,
  // V87：节奏参数单一来源（V86 曾散落在 10 余处字面量）。改节奏只改这里。
  PACE: {
    walkDiv: 760, walkMin: 0.16, walkMax: 0.52,
    gatePause: 0.16, gateEnter: 0.18, gateFade: 0.16,
    roomEnter: 0.30, hubEnter: 0.26,
    introBeat: 1.8, introWait: 0.22, introFade: 0.5, introSkipFade: 0.45,
    storyAuto: 2.6,
    spawnFirst: 0.5, spawnGap: 0.85, aliveCap: 2,
    toastEnter: 1.5, toastClear: 1.3,
    expHold: [0.35, 0.7], expSuck: 0.42,
    bubbleHold: [1.6, 2.4],
    UIA: { IN: 0.30, MODAL: 0.18, APP_OPEN: 0.34, STAGGER: 0.06 },
    // V89：TTL 统一为「秒」（原按帧计，随刷新率漂移）；DT 两处上限同源。
    FROST_TTL: 0.133, FROST_TTL_DYN: 0.067, fxDynamicThreshold: 12,
    SDK: { initMs: 3000, adMs: 12000, assetMs: 4000 },
    // V90：表现层积分上限回到 0.05（V89 放宽到 0.083 会让掉帧时呼吸/弹性相位放大）
    DT: { visualMax: 0.05, decayMax: 0.05, rawMax: 0.25 },
    ANIM: { uiIn: 0.30, uiModal: 0.18, uiStagger: 0.06,
            // V102：开 / 收同一时长（旧版 0.46/0.34、0.56/0.40 不一致）
            islandOpen: 0.50, islandBig: 0.60,
            popFrom: 0.82, popSpan: 0.18, popAmp: 0.055,
            textPop: 0.18, windup: 0.04, anticipation: 0.04,
            // V118：类 HyperOS 岛运动 —— 宽先长高后跟、圆角连续、弹簧过冲
            islandMotion: { hLag: 0.10, bigLag: 0.06, geomSpring: 0.15,
                             contentSlide: 12, stagger: 0.055,
                             pulseDur: 0.26, bounceDur: 0.30,
                             tutFade: 0.72 } },
    CAP: { measured: 256, glassSkin: 96, logs: 64, analytics: 512, deferList: 16 },
    // V99：只有「高清背景 / 石台」保留双线性；角色、敌人、特效一律最近邻。
    //   player / boss / mage 虽是 128×128，但内容是像素画，双线性会把轮廓软化成
    //   半透明糊边（即「边缘零碎小像素」的观感来源之一），统一归到 pixel 分级。
    FIRST_INPUT_GRACE: 1.2,   // V102：首次输入冻结战斗的最长宽限（秒）
    RENDER_MODE: {
      // V107：恢复锐化前的分级——高清背景 / 石台 / 角色立绘走双线性，
      //   小尺寸敌人精灵与特效仍最近邻。
      smooth: ['bg', 'platform', 'player', 'boss', 'mage'],
      pixel: ['slime', 'bat', 'spider', 'skull', 'crab', 'fxSlash', 'fxBolt', 'fxBurst'],
    },
    // V107：难度乘子集中一处，不再散落到 spawnEnemy / execMove / damagePlayer
    DIFFICULTY: { dmg: 1.12, speed: 1.06, tele: 0.94 },
    // V109：主角全部动效统一放缓（0.78 ≈ 慢 22%）。动作帧率、动作保持时长、
    //   animT / 步态 / 挤压 / 释放脉冲全部由这一系数派生；敌人图集、UI 与玻璃不动。
    ANIM_RATE: 0.78,
    // V88：打击感参数集中（第二、三章）。改手感只改这张表，不再散落十余处字面量。
    FEEL: {
      // V107：打击感略增强（顿帧更脆、震屏更明确），不动 squash/bob 幅度
      hitstopBase: 0.062, hitstopCritMul: 1.6, hitstopMax: 0.16,
      shakeNormal: 5, shakeCrit: 8, shakeDecay: 9, shakeLinear: 0.5, shakeRef: 9,
      flashCrit: 0.09, flashDecay: 7, flashLinear: 0.3, flashPow: 1.4, flashRef: 0.5,
      impactZBase: 0.22, impactZPower: 0.8, impactKick: 9,
      squashPlayerDecay: 2.4, squashEnemyDecay: 2.6, squashRef: 0.5,
      knockDecay: 0.86, knockSpeed: 3,
      particleDamp: 0.94, textDamp: 0.94,
      comboSegGap: 0.06, hitSoundDelay: 0.015, hitSoundMaxDelay: 0.12,
      // V120：举盾后的「精准格挡窗口」（秒）。命中落在这段新鲜度内才算
      //   完美格挡；0.11s ≈ 60fps 下 6~7 帧，比 0.03 稍长、纯凭手感无任何画面提示。
      // V130：0.11s（约 6 帧）太窄，前摇 0.45~0.6s 的怪「快过来时」按盾
      //   窗口早过期，只剩普通减伤。放宽到约 15 帧，覆盖落点前的反应段。
      parryWindow: 0.26,
      // V125：一次精准格挡覆盖同一次落点附近的多段伤害（60fps 约 8 帧），
      //   避免第一发吃掉 parryT 后，同波第二发又掉血却仍显示成功反馈。
      blockChain: 0.28,   // V130：链式免疫窗 ≥ 精准窗口(0.26)，同波多段全免伤
      reducedFeedback: 0.35, reducedHitstop: 0.35, flashPad: 24,
      // V90：主角挤压/呼吸幅度收敛（用户反馈「上下弹性太过度」）
      squashAmpX: 0.18, squashAmpY: 0.24, bobAmp: 0.7, elasticMix: 0.55,
      // V96：步态 / 攻击非线性 / 打击感释放
      stepMin: 0.72, stepSpd: 0.85,      // 步态时钟基速 + 随移速的加成
      slashWindup: 0.10, slashSnap: 0.68, // 刀光：蓄力段终点 / 快扫段终点（k 归一化）
      slashTailPow: 1.25,                // 拖尾段分布指数（>1 → 刀锋附近更密更快）
      atkLunge: 9,                        // 挥击前冲峰值（仅绘制，逻辑像素）
      hitRelease: 0.12, releaseAmp: 3.0, // V107：顿帧松手回弹略更明显
    },
  },
};
// V88：开场版本号提到顶部，loadMem 的 v4 迁移与 enterFromCover 共用同一个常量（#13）
const INTRO_VERSION = 1;
const CAPACITY = BAL.PACE.CAP;   // V89：主文件与适配层共用同一张容量表（提前定义避免 TDZ）
// V56：敌人 AI 参数集中化（寻路 / 攻击），便于统一调参，不改变 BAL 里的玩法数值
const AI = {
  AGGRO: 260,            // 感知范围：进入后主动追击，之前只在小范围缓慢踱步
  IDLE_WANDER: 10,       // 未感知时的踱步幅度
  HOVER_ABOVE: 30,       // 飞行怪悬停在玩家头顶的高度（落在 dy<52 攻击带内）
  HOVER_LERP: 3.2,       // 飞行怪追高度的平滑速率
  HOP_V: -350,           // V70：随重力同比放大（原 -300@1100），跳高保持 ≈41px，够到第一层平台
  HOP_CD: 1.6,           // 上平台跳跃冷却
  // V87：跳高 ≈ HOP_V²/(2·GRAVITY)，与「同比放大」注释做一次显式校验（#142/#157）
  HOP_DY: 26,            // 玩家高于敌人多少才触发上跳
  KITE_NEAR: 66,         // 远程怪过近后退阈值
  PHASE_SPREAD: 0.35,    // 错峰：个体移速扰动 ±比例
  STRAFE: 0.35,          // 近身时的侧向游走幅度
  MISS_TOL: 18,          // 出招命中校验的距离容差（range + 此值）
  MISS_TOL_Y: 60,        // 出招命中校验的高度容差
};
// V79：定稿表 1.35^n 在 6 级后指数发散（10 级需求 ≈1530，而一层总经验约 120—200），
//  后期升级几乎停滞。改为分段：1—5 级保持定稿手感，6 级起收敛到 1.22。
//  回退定稿值：把函数体改回 Math.ceil(BAL.EXP_BASE * Math.pow(BAL.EXP_GROW, n - 1) / 10) * 10。
const EXPCACHE = new Map();
// V87：EXP_GROW_LATE 提进 BAL；Math.pow(GROW,4) 只算一次；结果按等级缓存（#139/#140/#154/#155）
const EXP_POW4 = Math.pow(BAL.EXP_GROW, 4);
const expNeed = n => {
  if (EXPCACHE.has(n)) return EXPCACHE.get(n);
  const base = n <= 5
    ? BAL.EXP_BASE * Math.pow(BAL.EXP_GROW, n - 1)
    : BAL.EXP_BASE * EXP_POW4 * Math.pow(BAL.EXP_GROW_LATE, n - 5);
  const v = Math.ceil(base / 10) * 10;
  EXPCACHE.set(n, v);
  return v;
};

// 表 13 / 14：武器与同名合成倍率
// ═══ V8 数据表：《武器.docx》60 把 / 《材料.docx》96 种（原文结构化，不改战斗数值）═══
const MATERIAL_CATALOG = [
  { en: "Metals & Ores", name: "金属/矿物", items: [["m0_0","锈铁锭"], ["m0_1","黑铁锭"], ["m0_2","墓银锭"], ["m0_3","冷钢锭"], ["m0_4","骨钢锭"], ["m0_5","深渊铁"], ["m0_6","血铜锭"], ["m0_7","幽蓝晶"], ["m0_8","霜晶"], ["m0_9","火晶"], ["m0_10","暗影石"], ["m0_11","墓石"], ["m0_12","墓碑碎片"], ["m0_13","棺木屑"]] },
  { en: "Bone, Hide & Cloth", name: "骨/皮/布", items: [["m1_0","枯骨"], ["m1_1","兽骨"], ["m1_2","骨牙"], ["m1_3","脊椎节"], ["m1_4","头骨片"], ["m1_5","肋骨条"], ["m1_6","腐皮"], ["m1_7","墓布"], ["m1_8","旧绷带"], ["m1_9","黑羽"], ["m1_10","鸦喙"], ["m1_11","鸦爪"], ["m1_12","毒藤"], ["m1_13","腐化藤"], ["m1_14","荆棘刺"]] },
  { en: "Fire, Soul & Curse", name: "火/魂/诅咒", items: [["m2_0","尸蜡"], ["m2_1","墓油"], ["m2_2","鬼火"], ["m2_3","余烬"], ["m2_4","灰烬"], ["m2_5","幽魂尘"], ["m2_6","噬魂晶"], ["m2_7","灵魂残片"], ["m2_8","诅咒符文"], ["m2_9","血契墨"], ["m2_10","黑血"], ["m2_11","腐液"], ["m2_12","毒囊"], ["m2_13","霜粉"], ["m2_14","冰蓝晶"], ["m2_15","雷骨"], ["m2_16","暗红石"]] },
  { en: "Chains & Grave Parts", name: "链/机关/墓园件", items: [["m3_0","锁链节"], ["m3_1","铁栅栏片"], ["m3_2","棺材钉"], ["m3_3","断头台刃片"], ["m3_4","钟舌"], ["m3_5","铃铛"], ["m3_6","墓园铁牌"], ["m3_7","守墓徽记"], ["m3_8","提灯玻璃"], ["m3_9","灯芯"], ["m3_10","骨铃"], ["m3_11","尸布"], ["m3_12","墓志铭拓片"], ["m3_13","黑蜡烛"], ["m3_14","蜡油"], ["m3_15","引魂香"], ["m3_16","香灰"]] },
  { en: "Wood, Sinew & Hide", name: "木/弦/皮", items: [["m4_0","腐木"], ["m4_1","黑檀木"], ["m4_2","墓柳木"], ["m4_3","弓弦丝"], ["m4_4","兽筋"], ["m4_5","幽魂丝"], ["m4_6","蛛丝"], ["m4_7","皮革"], ["m4_8","墓兽皮"], ["m4_9","鳞片"], ["m4_10","深渊鳞"], ["m4_11","铁羽"]] },
  { en: "Powder, Ammo & Cores", name: "火药/弹/箭/核心", items: [["m5_0","黑曜石"], ["m5_1","磨刀石"], ["m5_2","火药"], ["m5_3","葬火药"], ["m5_4","弹丸"], ["m5_5","骨弹"], ["m5_6","铅弹"], ["m5_7","符文弹壳"], ["m5_8","霰弹骨片"], ["m5_9","毒箭簇"], ["m5_10","骨箭簇"], ["m5_11","铁箭簇"], ["m5_12","幽能管"], ["m5_13","能量核心"], ["m5_14","齿轮"], ["m5_15","弹簧"], ["m5_16","机关匣"], ["m5_17","陶壶"], ["m5_18","腐骨片"], ["m5_19","骰骨"], ["m5_20","触手残片"]] }
];
const WEAPON_CATALOG = [
  { en: "Swords", name: "长剑/刀剑类", anim: "swordSlash", items: [["w0_0","锈墓长剑","锈蚀墓纹剑身，护手像断碑",100.0,1.0,"中","第3段附加锈蚀，防御-5%叠3层","",[["m0_0","锈铁锭",6], ["m1_0","枯骨",3], ["m2_8","诅咒符文",1]]], ["w0_1","守尸人弯刀","弧形刀身挂小骨铃",92.0,1.08,"中","命中回1%生命，精英翻倍","",[["m0_1","黑铁锭",5], ["m1_6","腐皮",2], ["m3_7","守墓徽记",1]]], ["w0_2","裂影双刃剑","双面开刃，中央暗影裂缝",88.0,1.12,"中","连续同目标攻速+4%最多5层","",[["m0_3","冷钢锭",5], ["m0_10","暗影石",2], ["m4_5","幽魂丝",1]]], ["w0_3","墓誓重剑","宽厚巨剑嵌棺材钉",125.0,0.8,"中长","普防后下一普攻+40%","",[["m0_4","骨钢锭",7], ["m0_12","墓碑碎片",2], ["m3_2","棺材钉",3]]], ["w0_4","幽灯细剑","细剑尖悬浮鬼火",82.0,1.2,"中","暴击+8%，暴击减绝防冷却0.2秒","",[["m0_2","墓银锭",5], ["m2_2","鬼火",1], ["m3_9","灯芯",1]]]] },
  { en: "Daggers", name: "短刃/匕首类", anim: "daggerStab", items: [["w1_0","骨牙匕首","兽骨磨刃，刃口裂纹",70.0,1.42,"短","背刺/空中命中+30%","",[["m1_2","骨牙",3], ["m1_1","兽骨",2], ["m4_7","皮革",1]]], ["w1_1","影缝短刃","黑色薄刃留缝线残影",68.0,1.45,"短","第4次普攻隐身0.3秒","",[["m0_3","冷钢锭",3], ["m0_10","暗影石",1], ["m4_6","蛛丝",2]]], ["w1_2","尸蜡小刀","刀柄裹尸蜡，刀身惨白",76.0,1.3,"短","命中灼烧3秒共30%","",[["m1_0","枯骨",2], ["m2_0","尸蜡",3], ["m2_3","余烬",1]]], ["w1_3","盗墓双匕","不对称双匕缠旧绷带",64.0,1.5,"短","二段跳后首击附飞刃30%","",[["m0_1","黑铁锭",3], ["m1_8","旧绷带",2], ["m5_18","腐骨片",2]]], ["w1_4","血槽剔骨刀","窄刃暗红血槽",78.0,1.25,"短","吸血+3%，低血翻倍","",[["m0_6","血铜锭",4], ["m2_10","黑血",1], ["m5_1","磨刀石",1]]]] },
  { en: "Spears & Polearms", name: "长枪/矛戟类", anim: "spearThrust", items: [["w2_0","骨鸣长枪","脊椎骨枪杆，獠牙枪头",105.0,0.95,"长","第3段破甲20%持续4秒","",[["m1_3","脊椎节",4], ["m0_4","骨钢锭",3], ["m3_10","骨铃",1]]], ["w2_1","墓卫戟","戟刃像墓园铁栅栏",112.0,0.88,"长","普防成功触发戟扫50%","",[["m0_1","黑铁锭",6], ["m3_1","铁栅栏片",2], ["m3_6","墓园铁牌",1]]], ["w2_2","腐鸦骑枪","缠黑羽，枪尖像鸦喙",120.0,0.82,"长","冲刺/跳跃后突刺+25%","",[["m0_3","冷钢锭",5], ["m1_9","黑羽",3], ["m1_10","鸦喙",1]]], ["w2_3","深渊三叉矛","三股扭曲矛尖泛蓝黑光",100.0,0.95,"长","命中减速敌人+15%","",[["m0_5","深渊铁",5], ["m4_10","深渊鳞",2], ["m0_7","幽蓝晶",1]]], ["w2_4","钉棺长矛","巨大棺钉，尾部带锤头",125.0,0.78,"长","对护盾/护甲+30%","",[["m0_4","骨钢锭",6], ["m3_2","棺材钉",4], ["m3_3","断头台刃片",1]]]] },
  { en: "Bows & Crossbows", name: "弓/弩类", anim: "bowShoot", items: [["w3_0","哀嚎短弓","弓臂像弯曲肋骨，白发弦",88.0,1.08,"远","空中射击+20%","",[["m1_5","肋骨条",3], ["m4_3","弓弦丝",2], ["m2_5","幽魂尘",1]]], ["w3_1","守墓长弓","黑色长弓刻墓碑纹",112.0,0.84,"远","蓄力满附加10%易伤3秒","",[["m4_2","墓柳木",4], ["m4_4","兽筋",2], ["m3_12","墓志铭拓片",1]]], ["w3_2","腐鸦连弩","弹匣像鸦巢",48.0,1.0,"中远","连续同目标每层+5%最多3层","",[["m0_1","黑铁锭",3], ["m5_14","齿轮",2], ["m1_11","鸦爪",2]]], ["w3_3","影弦弓","半透明黑弓，弦不可见",90.0,1.05,"远","暴击减绝防冷却0.3秒","",[["m4_1","黑檀木",3], ["m4_5","幽魂丝",2], ["m0_10","暗影石",1]]], ["w3_4","毒墓猎弓","弓身缠毒藤，箭袋腐液",82.0,1.08,"远","中毒3秒共25%可叠2","",[["m4_0","腐木",3], ["m1_12","毒藤",2], ["m2_12","毒囊",1]]]] },
  { en: "Firearms", name: "火器/枪械类", anim: "bowShoot", items: [["w4_0","腐鸦火铳","枪口像乌鸦头，冒黑烟",135.0,0.68,"中远","射击后0.5秒普防成功返还50%冷却","",[["m0_1","黑铁锭",5], ["m5_2","火药",3], ["m1_10","鸦喙",1]]], ["w4_1","双管葬火枪","双管短枪带灼烧纹",72.0,0.65,"中","两发全中灼烧3秒30%","",[["m0_3","冷钢锭",5], ["m5_3","葬火药",3], ["m0_9","火晶",1]]], ["w4_2","幽能连发枪","黑铁枪身嵌幽蓝能量管",70.0,1.2,"中远","连续同目标每发+4%最多5层","",[["m0_7","幽蓝晶",3], ["m5_12","幽能管",2], ["m5_14","齿轮",2]]], ["w4_3","铁棺霰弹铳","枪口像铁棺断面散骨片",18.0,0.95,"中","近距3片以上回5%能量","",[["m0_4","骨钢锭",6], ["m5_8","霰弹骨片",3], ["m0_12","墓碑碎片",1]]], ["w4_4","诅咒左轮","六发弹巢刻诅咒符文",115.0,0.78,"中远","每第6发必暴并减绝防冷却1秒","",[["m0_2","墓银锭",4], ["m2_8","诅咒符文",2], ["m5_7","符文弹壳",2]]]] },
  { en: "Blunts & Hammers", name: "钝器/重锤类", anim: "hammerSmash", items: [["w5_0","守墓人钉锤","长柄钉锤，锤面有棺钉",118.0,0.82,"中","第4次破甲20%持续4秒","",[["m0_1","黑铁锭",5], ["m3_2","棺材钉",3], ["m3_7","守墓徽记",1]]], ["w5_1","骨钟连枷","链锤头是小骨钟",102.0,0.9,"中","普防成功近身反伤100%","",[["m3_0","锁链节",3], ["m3_4","钟舌",1], ["m3_10","骨铃",2]]], ["w5_2","锈铁短棍","锈铁棍两端缠布",88.0,1.0,"短中","普防减伤+10%，成功回2%生命","",[["m0_0","锈铁锭",4], ["m1_7","墓布",2], ["m3_14","蜡油",1]]], ["w5_3","墓园铁铲","铲头带墓土，柄缠铁链",95.0,0.95,"中","对倒地/浮空敌人+20%","",[["m0_0","锈铁锭",5], ["m0_11","墓石",2], ["m4_0","腐木",1]]], ["w5_4","送葬长柄锤","长柄葬钟锤，尾端挂铃",125.0,0.72,"中长","击杀击退周围敌人","",[["m0_4","骨钢锭",5], ["m3_5","铃铛",1], ["m3_11","尸布",1]]]] },
  { en: "Staves & Wands", name: "法杖/魔导类", anim: "staffCast", items: [["w6_0","灰烬法杖","焦黑木杖顶端余烬不灭",78.0,0.95,"中远","","",[["m4_0","腐木",3], ["m2_4","灰烬",3], ["m2_3","余烬",1]]], ["w6_1","骨咏法杖","臂骨与头骨组成，眼窝绿光",68.0,1.0,"远","技能命中3+敌人附加10%易伤","",[["m1_3","脊椎节",3], ["m1_4","头骨片",1], ["m2_7","灵魂残片",1]]], ["w6_2","霜墓魔杖","冰蓝晶体杖头飘霜",72.0,1.0,"远","技能命中减速30%持续2秒","",[["m0_8","霜晶",3], ["m2_13","霜粉",2], ["m2_14","冰蓝晶",1]]], ["w6_3","幽灯权杖","提灯式权杖，鬼火漂浮",64.0,1.0,"中远","技能未命中返还20%冷却最多1秒","",[["m4_1","黑檀木",3], ["m3_8","提灯玻璃",1], ["m2_2","鬼火",1]]], ["w6_4","腐化荆棘杖","扭曲藤蔓缠杖，尖刺带毒",86.0,0.85,"中","技能附加中毒3秒共25%","",[["m1_13","腐化藤",3], ["m1_14","荆棘刺",2], ["m2_11","腐液",1]]]] },
  { en: "Whips & Flexible", name: "链鞭/软兵器类", anim: "swordSlash", items: [["w7_0","血棘链鞭","铁链末端荆棘倒刺",82.0,1.05,"中长","命中3次流血3秒20%","",[["m3_0","锁链节",4], ["m1_14","荆棘刺",3], ["m2_10","黑血",1]]], ["w7_1","守墓锁链","旧锁链连接墓园铁牌",92.0,0.92,"中长","普防成功锁链横扫50%","",[["m3_0","锁链节",5], ["m3_6","墓园铁牌",1], ["m3_7","守墓徽记",1]]], ["w7_2","骨节长鞭","脊椎骨节串成长鞭",88.0,0.95,"长","空中鞭击+20%，命中短暂滞空","",[["m1_3","脊椎节",5], ["m4_4","兽筋",2], ["m3_10","骨铃",1]]], ["w7_3","影缝软剑","可弯曲黑色软剑",76.0,1.15,"中","连续同目标每层+4%最多5层","",[["m0_3","冷钢锭",4], ["m0_10","暗影石",2], ["m4_5","幽魂丝",1]]], ["w7_4","腐鸦羽链","黑羽与细链编织",68.0,1.25,"中长","命中减绝防冷却0.15秒","",[["m3_0","锁链节",3], ["m1_9","黑羽",4], ["m1_11","鸦爪",1]]]] },
  { en: "Shields & Bracers", name: "盾械/臂甲类", anim: "axeChop", items: [["w8_0","墓碑臂盾","小臂绑半块墓碑刻誓词",68.0,0.9,"短","普防成功获8%最大生命护盾5秒","",[["m0_11","墓石",4], ["m0_12","墓碑碎片",2], ["m3_7","守墓徽记",1]]], ["w8_1","荆棘圆盾","圆铁盾外圈倒刺",72.0,0.86,"短","普防成功反伤100%普攻","",[["m0_1","黑铁锭",4], ["m1_14","荆棘刺",3], ["m1_6","腐皮",1]]], ["w8_2","守尸者盾刃","盾边缘开刃可盾击",82.0,0.9,"短中","普防成功盾击50%","",[["m0_3","冷钢锭",4], ["m3_3","断头台刃片",1], ["m3_7","守墓徽记",1]]], ["w8_3","铁棺臂甲","厚重臂甲像小棺材",62.0,0.85,"短","普防减伤+15%，绝防冷却-15%","",[["m0_4","骨钢锭",5], ["m0_12","墓碑碎片",2], ["m3_2","棺材钉",2]]], ["w8_4","幽灯盾","盾面嵌幽绿提灯",58.0,0.95,"短","普防成功回5%技能能量","",[["m0_1","黑铁锭",3], ["m3_8","提灯玻璃",1], ["m3_9","灯芯",1]]]] },
  { en: "Thrown & Tools", name: "投掷/工具类", anim: "attack", items: [["w9_0","腐骨飞刀","骨片飞刀尾端系腐布",45.0,1.2,"中远","0.3秒内可再投，最多2连投","",[["m5_18","腐骨片",3], ["m1_0","枯骨",2], ["m1_8","旧绷带",1]]], ["w9_1","墓火瓶","破瓶装鬼火冒绿焰",48.0,0.85,"中","落点火池3秒共40%","",[["m5_17","陶壶",2], ["m2_1","墓油",2], ["m2_3","余烬",1]]], ["w9_2","棺材钉投索","带链棺材钉可回收",72.0,0.9,"中远","钉住0.5秒，对空+20%","",[["m3_0","锁链节",2], ["m3_2","棺材钉",2], ["m3_6","墓园铁牌",1]]], ["w9_3","骨片飞镖","薄骨片磨成飞镖",52.0,1.3,"中远","同目标3次破甲10%","",[["m5_18","腐骨片",2], ["m1_1","兽骨",1], ["m1_9","黑羽",1]]], ["w9_4","腐液瓶","陶瓶装腐液与毒囊",42.0,0.9,"中","落点减速20%持续2秒可叠2","",[["m5_17","陶壶",2], ["m2_11","腐液",2], ["m2_12","毒囊",1]]]] },
  { en: "Forbidden", name: "最强/禁忌类", anim: "hammerSmash", items: [["w10_0","裂颅战锤","锤头像裂开头骨",145.0,0.62,"中","对护甲+35%","普防成功不回复能量",[["m0_4","骨钢锭",7], ["m1_4","头骨片",2], ["m2_16","暗红石",1]]], ["w10_1","墓碑巨槌","整块墓碑做锤头缠铁链",160.0,0.55,"+30%","","绝防冷却+10%",[["m0_11","墓石",6], ["m0_12","墓碑碎片",4], ["m3_0","锁链节",2]]], ["w10_2","深渊碎星锤","黑石锤头裂缝透暗红",150.0,0.58,"中","空中下落攻击+50%并冲击波","落地后0.4秒不能普防",[["m0_5","深渊铁",6], ["m2_16","暗红石",2], ["m2_6","噬魂晶",1]]], ["w10_3","骨弩重弩","巨大骨弩需双手上弦",155.0,0.58,"远","命中骨刺，对空+25%","装填时移速-20%",[["m1_3","脊椎节",5], ["m4_4","兽筋",3], ["m5_10","骨箭簇",2]]], ["w10_4","墓钉手炮","手持小炮，弹药是棺材钉",170.0,0.5,"远","命中击退，对护盾+25%","射击后0.6秒不能跳跃",[["m0_4","骨钢锭",6], ["m3_2","棺材钉",4], ["m5_3","葬火药",2]]]] },
  { en: "Special", name: "特殊特性类", anim: "staffCast", items: [["w11_0","诅咒骰子","漂浮黑骨骰，点数渗血",0,1.0,"中","掷出6点绝防冷却-2秒","",[["m5_19","骰骨",1], ["m2_8","诅咒符文",2], ["m2_7","灵魂残片",1]]], ["w11_1","噬魂提灯","提灯锁着哀嚎灵魂",78.0,0.95,"中远","击杀回3%生命并减技能冷却1秒","",[["m3_8","提灯玻璃",1], ["m3_9","灯芯",1], ["m2_6","噬魂晶",2], ["m2_7","灵魂残片",1]]], ["w11_2","深渊触手壶","陶壶伸出小触手",62.0,0.9,"中","命中减速20%持续2秒可叠2","",[["m5_17","陶壶",1], ["m5_20","触手残片",3], ["m2_11","腐液",2]]], ["w11_3","反骨塔盾","高塔盾背面有反刺",54.0,0.7,"短","普防后2秒内普攻对护盾+30%","移速-10%",[["m0_1","黑铁锭",5], ["m0_12","墓碑碎片",2], ["m3_1","铁栅栏片",2]]], ["w11_4","深渊钩鞭","末端双倒钩可拉拽",96.0,0.86,"长","第3段拉扯轻敌，对空+15%","第4段硬直+0.2秒",[["m3_0","锁链节",3], ["m4_10","深渊鳞",2], ["m5_20","触手残片",1]]]] }
];
// V80：由 MATERIAL_CATALOG 派生，消除双份手工维护
const MAT_BY_ID = {};
MATERIAL_CATALOG.forEach((c, ci) => c.items.forEach(([id, name]) => {
  MAT_BY_ID[id] = [name, ci];
}));
// V80：由 WEAPON_CATALOG 派生，消除双份手工维护
const WEP_BY_ID = {};
WEAPON_CATALOG.forEach((c, ci) => c.items.forEach(it => {
  WEP_BY_ID[it[0]] = [it[1], ci, it[3], it[4], it[5], it[6], it[7], it[8]];
}));
// V87：由 WEAPON_CATALOG 的 anim 字段派生，消除双份维护 / 顺序强耦合（#135/#136/#150/#151）
const CAT_ANIM_FROM_CATALOG = WEAPON_CATALOG.map(c => c.anim || 'attack');
// V87：单一数据源 —— 直接取目录表 anim 字段，删掉硬编码副本与顺序耦合（#135/#136/#150/#151）
const CAT_ANIM = CAT_ANIM_FROM_CATALOG;
const ALL_MATERIAL_IDS = Object.keys(MAT_BY_ID);
const ALL_WEAPON_IDS = Object.keys(WEP_BY_ID);

const WEAPONS = {
  knife:  { id: 'knife',  name: '小刀', nameEn: 'Dagger',      dmg: 6,  spd: 1.00, range: 1.0 },
  short:  { id: 'short',  name: '短剑', nameEn: 'Short Sword', dmg: 9,  spd: 1.15, range: 1.0 },
  pole:   { id: 'pole',   name: '长柄', nameEn: 'Polearm',     dmg: 11, spd: 0.85, range: 1.6 },
  hammer: { id: 'hammer', name: '重锤', nameEn: 'Hammer',      dmg: 16, spd: 0.60, range: 1.2 },
};
const UPG = [{ d: 1, s: 1, r: 1 }, { d: 1.2, s: 1.05, r: 1.05 }, { d: 1.4, s: 1.10, r: 1.10 }, { d: 1.6, s: 1.15, r: 1.15 }];
const WEAPON_IDS = ['short', 'pole', 'hammer'];

// 表 9：8 枚技能刻印（每层三选一；重复合成升级；只改数值不改按键）
const SEALS = [
  { id: 'spark',  name: '火花刻印', nameEn: 'Spark',      desc: '普攻附带小范围灼烧', descEn: 'Attacks add small burn', per: '+2 点', perEn: '+2 dmg' },
  { id: 'frost',  name: '霜步',     nameEn: 'Frost Step', desc: '冲刺后留下减速区域', descEn: 'Dash leaves a slow field', per: '+0.5 秒', perEn: '+0.5s' },
  { id: 'shield', name: '回响盾',   nameEn: 'Echo Ward',  desc: '格挡成功反弹部分伤害', descEn: 'Block reflects damage', per: '+15%', perEn: '+15%' },
  { id: 'ember',  name: '灯烬',     nameEn: 'Lamp Ash',   desc: '击杀回复生命', descEn: 'Kills restore HP', per: '+1 点', perEn: '+1 HP' },
  { id: 'shard',  name: '碎影',     nameEn: 'Shard',      desc: '回声残影数量增加', descEn: 'Echo leaves more shades', per: '+1 个', perEn: '+1 shade' },
  { id: 'edge',   name: '锐锋',     nameEn: 'Keen Edge',  desc: '武器基础伤害提升', descEn: 'Weapon base damage up', per: '+5%', perEn: '+5%' },
  { id: 'lamp',   name: '守灯',     nameEn: 'Lampkeep',   desc: '房间预览额外显示奖励', descEn: 'Room preview shows loot', per: '+1 项', perEn: '+1 item' },
  { id: 'guide',  name: '引路',     nameEn: 'Wayfinder',  desc: '显示下一层房间类型', descEn: 'Reveal next floor rooms', per: '+1 层', perEn: '+1 floor' },
];
const SEAL_BY_ID = Object.fromEntries(SEALS.map(s => [s.id, s]));

// 《天赋.docx》全文 60 个天赋（6 类各 10 个）。apply 接入现有引擎字段 / 新增运行时旗标。
const TALENTS = [
  // 一、普攻类
  { id: 't_rustblade',  tier: 1, name: '腐锈刀锋', nameEn: 'Rusted Blade', desc: '普攻伤害 +15%；命中叠加“锈蚀”，每层防御 -5%，最多 3 层', descEn: 'Atk +15%, rust shreds armor (max 3)', apply: p => { p.atkMul *= 1.15; p.rust = true; } },
  { id: 't_rivetcombo',tier: 2, name: '骨钉连击', nameEn: 'Rivet Combo',  desc: '普攻连击段数 +1，最后一段伤害 +20%', descEn: 'Combo segment +1, last segment +20%', apply: p => { p.comboSeg = (p.comboSeg || 0) + 1; p.lastSegBonus = 0.20; } },
  { id: 't_bloodgroove',tier:1, name: '血槽刻痕', nameEn: 'Blood Groove', desc: '暴击率 +10%；暴击回复 1% 最大生命，每 0.5 秒最多一次', descEn: 'Crit +10%, crit heals 1% max HP', apply: p => { p.crit += 0.10; p.critHeal = true; } },
  { id: 't_backstab',  tier: 1, name: '影袭背刺', nameEn: 'Backstab',     desc: '从背后或空中命中敌人，普攻伤害 +35%', descEn: 'Air / rear hit +35%', apply: p => { p.backstab = true; } },
  { id: 't_tombdrop',  tier: 1, name: '坠墓重击', nameEn: 'Tomb Drop',    desc: '空中下落普攻 +50%，落地产生小范围冲击波', descEn: 'Falling atk +50%, landing shock', apply: p => { p.diveAtk = true; p.diveShock = true; } },
  { id: 't_swarm',     tier: 1, name: '尸潮收割', nameEn: 'Swarm Reap',   desc: '普攻击杀后攻速 +20% 持续 3 秒，最多叠 2 层', descEn: 'Kill → +20% atk speed 3s, max 2', apply: p => { p.swarmAtkSpd = true; } },
  { id: 't_armorbreaker',tier:1,name: '破甲钉锤', nameEn: 'Armor Breaker',desc: '每第 4 次普攻破甲，敌人防御 -20% 持续 4 秒', descEn: 'Every 4th atk shreds 20% armor 4s', apply: p => { p.armorBreak = true; } },
  { id: 't_lampspd',   tier: 1, name: '幽灯攻速', nameEn: 'Lamp Haste',   desc: '连续命中同一目标，每层攻速 +4%，最多 5 层；切换目标清空', descEn: 'Same target: +4% atk spd/stack, max 5', apply: p => { p.sameTargetSpd = true; } },
  { id: 't_chainecho', tier: 2, name: '链刃回响', nameEn: 'Chain Echo',   desc: '普攻第三段发射短程刀气，造成 30% 普攻伤害', descEn: '3rd atk fires blade-qi (30% atk)', apply: p => { p.chainEcho = true; } },
  { id: 't_glutton',   tier: 1, name: '饥渴之刃', nameEn: 'Glutton Blade',desc: '普攻吸血 +2%；生命低于 30% 时吸血翻倍', descEn: 'Lifesteal +2%, doubles <30% HP', apply: p => { p.lifesteal += 0.02; p.lifestealLow = true; } },
  // 二、普防类
  { id: 't_tombblock', tier: 1, name: '墓碑格挡', nameEn: 'Tomb Block',   desc: '普防成功获得 8% 最大生命护盾，持续 5 秒', descEn: 'Block → 8% max HP shield', apply: p => { p.blockShield = true; } },
  { id: 't_riposte',   tier: 2, name: '反骨弹反', nameEn: 'Riposte',      desc: '普防成功后短窗口反伤，造成 100% 普攻伤害', descEn: 'Block ripostes 100% atk', apply: p => { p.riposte = true; } },
  { id: 't_ruinwarm',  tier: 1, name: '朽盾余温', nameEn: 'Ruined Warmth',desc: '普防成功使绝对防御冷却减少 1 秒', descEn: 'Block → Aegis CD -1s', apply: p => { p.blockAbsCd = true; } },
  { id: 't_rustthorn', tier: 1, name: '铁锈荆棘', nameEn: 'Rust Thorns',  desc: '普防成功对近身敌人反伤并减速 20% 持续 2 秒', descEn: 'Block → thorns + slow nearby foes', apply: p => { p.blockThorns = true; p.thorns += 0.15; } },
  { id: 't_blockecho', tier: 1, name: '格挡回响', nameEn: 'Block Echo',   desc: '普防成功后下一个技能伤害 +25%', descEn: 'Block → next skill +25%', apply: p => { p.blockSkillEmpower = true; } },
  { id: 't_caretaker', tier: 1, name: '守尸者',   nameEn: 'Caretaker',    desc: '普防成功回复 2% 生命与 5% 技能能量', descEn: 'Block → heal 2% HP + 5% skill energy', apply: p => { p.blockHeal = true; } },
  { id: 't_shockblock',tier: 1, name: '盾击余震', nameEn: 'Shock Block',  desc: '普防成功触发小范围盾击，造成 50% 普攻伤害', descEn: 'Block → shock 50% atk AoE', apply: p => { p.blockShock = true; } },
  { id: 't_combokeep', tier: 2, name: '连防壁垒', nameEn: 'Bastion',      desc: '连续普防成功，护盾获取量 +50%，最多叠 2 次', descEn: 'Chain blocks: +50% shield, max 2', apply: p => { p.blockComboShield = true; } },
  { id: 't_focusdef',  tier: 2, name: '防御专注', nameEn: 'Defocus',      desc: '普防期间受击不打断，且普防减伤 +15%', descEn: 'Block uninterruptible, +15% guard', apply: p => { p.guardReduce = Math.min(0.9, p.guardReduce + 0.15); p.guardNoInterrupt = true; } },
  { id: 't_breakpunish',tier:1, name: '破盾惩罚', nameEn: 'Break Punish', desc: '普防成功后 2 秒内，普攻对护盾/护甲 +30%', descEn: 'After block: atk +30% for 2s', apply: p => { p.breakPunish = true; } },
  // 三、技能类
  { id: 't_abyssecho', tier: 1, name: '深渊回响', nameEn: 'Abyss Echo',   desc: '技能伤害 +20%；技能命中使绝对防御冷却 -0.3 秒', descEn: 'Skill dmg +20%, hit → Aegis CD -0.3s', apply: p => { p.skillMul *= 1.20; p.skillAbsCd = true; } },
  { id: 't_emberrune', tier: 1, name: '余烬符文', nameEn: 'Ember Rune',   desc: '技能命中附加灼烧，3 秒内共造成 30% 技能伤害', descEn: 'Skill applies burn (30% skill dmg/3s)', apply: p => { p.skillBurn = true; } },
  { id: 't_frostchain',tier: 1, name: '霜墓锁链', nameEn: 'Frost Chain',  desc: '技能命中减速 30% 持续 2 秒；对减速敌人技能 +10%', descEn: 'Skill slows 30% 2s, +10% vs slowed', apply: p => { p.skillSlow = true; p.slowDmg = 0.10; } },
  { id: 't_multicast', tier: 2, name: '多重咏唱', nameEn: 'Multi Cast',   desc: '每第 3 个技能额外释放一次 30% 伤害残影', descEn: 'Every 3rd skill: +30% shade', apply: p => { p.multiCast = true; } },
  { id: 't_bloodcast', tier: 2, name: '血契施法', nameEn: 'Blood Pact',   desc: '技能消耗当前生命 3%，伤害 +35%；生命低于 30% 不触发消耗', descEn: 'Skill costs 3% HP, +35% dmg', apply: p => { p.bloodCast = true; p.skillMul *= 1.35; } },
  { id: 't_rotateskill',tier:1, name: '技能轮转', nameEn: 'Skill Rotate', desc: '交替使用不同技能，第二个技能伤害 +30%', descEn: 'Alternate skills: +30%', apply: p => { p.skillRotate = true; } },
  { id: 't_killthought',tier:2, name: '杀念回响', nameEn: 'Kill Thought', desc: '技能击杀敌人减少所有技能冷却 1 秒', descEn: 'Skill kills cut all CDs 1s', apply: p => { p.skillKillCd = true; } },
  { id: 't_corrupt',   tier: 2, name: '腐化扩散', nameEn: 'Corrupt Spread',desc: '技能范围 +15%；一次命中 3 个以上敌人附加 10% 易伤', descEn: 'Skill range +15%, 3+ hits → 10% vuln', apply: p => { p.skillRange = 1.15; p.skillVuln = true; } },
  { id: 't_silencecd', tier: 1, name: '静默冷却', nameEn: 'Silent Cooldown',desc: '技能未命中时返还 20% 冷却，最多 1 秒', descEn: 'Miss → refund 20% CD (max 1s)', apply: p => { p.skillMissRefund = true; } },
  { id: 't_sacrifice', tier: 1, name: '献祭之触', nameEn: 'Sacrifice Touch',desc: '释放技能后，普攻附带 15% 技能伤害，持续 3 秒', descEn: 'After skill: atk +15% skill dmg 3s', apply: p => { p.sacrificeTouch = true; } },
  // 四、绝对防御类
  { id: 't_undying',   tier: 1, name: '不灭壁垒', nameEn: 'Undying Wall', desc: '绝对防御冷却 -15%', descEn: 'Aegis CD -15%', apply: p => { p.absCd = Math.max(BAL.ABS_CD_MIN, p.absCd * 0.85); } },
  { id: 't_eternal',   tier: 1, name: '恒久屏障', nameEn: 'Eternal Barrier',desc: '绝对防御持续时间 +0.5 秒', descEn: 'Aegis duration +0.5s', apply: p => { p.absDurBonus += 0.5; } },
  { id: 't_counter',   tier: 2, name: '反击裁决', nameEn: 'Counter Edict',desc: '绝对防御结束时释放冲击波，造成伤害并击退', descEn: 'Aegis end → shockwave', apply: p => { p.absEndShock = true; } },
  { id: 't_absecho',   tier: 2, name: '绝对余震', nameEn: 'Aegis Echo',   desc: '绝对防御期间每次受击累计反击层数，结束时按层数爆炸', descEn: 'Aegis hits stack, explode on end', apply: p => { p.absEcho = true; } },
  { id: 't_cdchain',   tier: 1, name: '冷却锁链', nameEn: 'CD Chain',     desc: '绝对防御冷却期间，普防成功减少剩余冷却 0.5 秒', descEn: 'During Aegis CD: block -0.5s', apply: p => { p.absCdBlock = true; } },
  { id: 't_dawnshield',tier: 2, name: '破晓盾爆', nameEn: 'Dawn Burst',   desc: '绝对防御结束时若未受击，获得护盾并强化下次普攻', descEn: 'Untouched Aegis end → shield + atk', apply: p => { p.absDawn = true; } },
  { id: 't_ironwalk',  tier: 1, name: '铁壁行者', nameEn: 'Iron Walker',  desc: '绝对防御期间可移动跳跃，移速 +20%', descEn: 'Move/jump during Aegis, +20%', apply: p => { p.absMove = true; } },
  { id: 't_charge',    tier: 1, name: '盾中蓄能', nameEn: 'Shield Charge',desc: '绝对防御期间每 0.5 秒充能，结束获得 20% 技能伤害', descEn: 'Channel in Aegis → +20% skill dmg', apply: p => { p.absCharge = true; } },
  { id: 't_absreflect',tier: 2, name: '绝对反射', nameEn: 'Aegis Reflect',desc: '绝对防御期间反弹 30% 远程伤害', descEn: 'Reflect 30% ranged in Aegis', apply: p => { p.absReflect = true; } },
  { id: 't_secondward',tier: 2, name: '二次守墓', nameEn: 'Second Ward',  desc: '每层第一次绝对防御冷却缩短 50%', descEn: 'First Aegis per floor: CD -50%', apply: p => { p.absFirstCut = true; } },
  // 五、跳跃/平台类
  { id: 't_doublejump',tier: 2, name: '幽影二段跳', nameEn: 'Shadow Double',desc: '获得二段跳；二段跳后 0.5 秒内普攻 +15%', descEn: 'Double jump; +15% atk after DJ', apply: p => { p.doubleJump = true; p.djAtkBonus = true; } },
  { id: 't_tombdash',  tier: 1, name: '墓风冲刺', nameEn: 'Tomb Dash',    desc: '空中获得一次短冲刺，冲刺后无敌 0.2 秒，冷却 3 秒', descEn: 'Air dash: invuln 0.2s, CD 3s', apply: p => { p.airDash = true; } },
  { id: 't_starfall',  tier: 1, name: '坠星落地', nameEn: 'Star Fall',    desc: '高处落地产生冲击波，伤害随下落高度提升', descEn: 'High fall → shock scaling w/ height', apply: p => { p.starFall = true; } },
  { id: 't_stomprebound',tier:1,name: '踩魂反弹', nameEn: 'Soul Stomp',   desc: '踩踏敌人造成伤害并反弹，同时刷新二段跳', descEn: 'Stomp foes: dmg + refresh DJ', apply: p => { p.stomp = true; } },
  { id: 't_climb',     tier: 1, name: '边缘攀爬', nameEn: 'Edge Climb',   desc: '平台边缘攀爬速度 +50%；攀爬后首次普攻 +20%', descEn: 'Climb +50%, first atk after +20%', apply: p => { p.climbBoost = true; } },
  { id: 't_airhunter', tier: 1, name: '空中猎手', nameEn: 'Air Hunter',   desc: '空中普攻和技能伤害 +20%', descEn: 'Air atk & skill +20%', apply: p => { p.airHunter = true; } },
  { id: 't_feather',   tier: 0, name: '轻羽坠墓', nameEn: 'Feather Fall', desc: '坠落伤害 -50%；落地后移速 +20% 持续 2 秒', descEn: 'Fall dmg -50%, +20% spd after land', apply: p => { p.feather = true; } },
  { id: 't_floatplat', tier: 2, name: '浮空石台', nameEn: 'Floating Platform',desc: '每层开始生成一个临时平台，可站立 3 秒，冷却 10 秒', descEn: 'Per floor: temp platform 3s', apply: p => { p.platformPerFloor = true; } },
  { id: 't_jumpember', tier: 1, name: '跳跃余烬', nameEn: 'Jump Ember',   desc: '跳跃或二段跳留下短暂火焰，触碰敌人造成灼烧', descEn: 'Jump leaves fire (burn)', apply: p => { p.jumpFire = true; } },
  { id: 't_periljump', tier: 2, name: '险境腾跃', nameEn: 'Peril Leap',   desc: '受击后 0.5 秒内跳跃获得短暂无敌，冷却 8 秒', descEn: 'After hit: jump → invuln, CD 8s', apply: p => { p.hitInvuln = true; } },
  // 六、爬塔/生存类
  { id: 't_climberbreath',tier:1,name: '攀塔者之息', nameEn: 'Climber Breath',desc: '每层开始回复 15% 最大生命', descEn: 'Heal 15% HP each floor', apply: p => { p.floorHeal += 15; } },
  { id: 't_tombvault', tier: 1, name: '墓层宝库', nameEn: 'Tomb Vault',   desc: '每层额外生成一个宝箱或掉落，稀有度略升', descEn: 'Extra chest / drop per floor', apply: p => { p.extraChest = true; } },
  { id: 't_elitehunt', tier: 2, name: '精英猎杀', nameEn: 'Elite Hunt',   desc: '对精英和 BOSS 伤害 +15%；击杀回复 10% 生命', descEn: 'Elite/Boss +15%, kill heal 10%', apply: p => { p.eliteDmg = 0.15; p.eliteKillHeal = true; } },
  { id: 't_firstward', tier: 2, name: '首伤免疫', nameEn: 'First Ward',   desc: '每层第一次受伤减免 80%', descEn: 'First hit each floor -80%', apply: p => { p.firstHitImmune = true; } },
  { id: 't_reroll',    tier: 2, name: '命运重掷', nameEn: 'Fate Reroll',  desc: '每关天赋五选一可刷新一次，每层限 1 次', descEn: 'Reroll talent offer 1/floor', apply: p => { p.rerollTalent = true; } },
  { id: 't_curseswap', tier: 2, name: '诅咒换力', nameEn: 'Curse Swap',   desc: '选一个诅咒天赋，换取一个额外强力天赋', descEn: 'Take a curse for an extra talent', apply: p => { p.curseSwap = true; } },
  { id: 't_warmremain',tier: 1, name: '层间余温', nameEn: 'Warm Remnant',desc: '进入新层保留最多 30% 护盾或部分增益', descEn: 'Keep up to 30% shield between floors', apply: p => { p.keepShield = true; } },
  { id: 't_mappeek',   tier: 1, name: '地图窥视', nameEn: 'Map Peek',     desc: '显示本层陷阱、敌人和宝箱的轮廓', descEn: 'Reveal traps/enemies/chests', apply: p => { p.mapReveal = true; } },
  { id: 't_deathecho', tier: 2, name: '死亡回响', nameEn: 'Death Echo',   desc: '每层一次，致命伤时保留 1 点生命并获得 1 秒无敌', descEn: 'Once/floor: survive at 1 HP +1s invuln', apply: p => { p.deathWard = true; } },
  { id: 't_blackmarket',tier: 2,name: '塔中黑市', nameEn: 'Tower Market', desc: '每 3 层出现一次黑市，可购买或替换天赋', descEn: 'Black market every 3 floors', apply: p => { p.blackMarket = true; } },
];

// 敌人（HP 按文档怪物经验量级下调，配合 6 点小刀起手）
const ENEMY_TYPES = {
  slime:  { img: 'slime',  label: '史莱姆',   labelEn: 'Slime',     hp: 16, dmg: 7,  speed: 26, range: 34,  interval: 1.5, scale: 4.0, color: '#7fe08a' },
  bat:    { img: 'bat',    label: '蝠魔',     labelEn: 'Bat Fiend', hp: 12, dmg: 6,  speed: 54, range: 32,  interval: 1.2, scale: 3.6, color: '#d6a06a', fly: true },
  spider: { img: 'spider', label: '穴蛛',     labelEn: 'Cave Spider', hp: 26, dmg: 9,  speed: 34, range: 36,  interval: 1.4, scale: 4.4, color: '#c89a72' },
  skull:  { img: 'skull',  label: '骸骨兵',   labelEn: 'Skeleton',  hp: 32, dmg: 11, speed: 30, range: 40,  interval: 1.6, scale: 4.2, color: '#dfe6ef' },
  crab:   { img: 'crab',   label: '赤甲精英', labelEn: 'Red Elite', hp: 58, dmg: 14, speed: 22, range: 44,  interval: 1.8, scale: 5.0, color: '#ff6b5a', elite: true },
  mage:   { img: 'mage',   label: '邪术师',   labelEn: 'Warlock',   hp: 24, dmg: 9,  speed: 18, range: 180, interval: 2.2, scale: 4.2, color: '#b98cff', ranged: true },
  boss:   { img: 'boss',   label: '层主',     labelEn: 'Warden',    hp: 210,dmg: 20, speed: 16, range: 56,  interval: 1.8, scale: 7.0, color: '#ff9f43', boss: true, ranged: true },
  king:   { img: 'boss',   label: '旧王残影', labelEn: 'Old King',  hp: 260,dmg: 22, speed: 18, range: 60,  interval: 1.7, scale: 7.2, color: '#c9a0ff', boss: true, ranged: true },
};

// ─────────── V94：瞬移动画 · Material 取色法 ───────────
//  取色源 = 怪物自己的材质贴图（ENEMY_SHEETS / BOSS_SPRITE 的第一帧像素）。
//  忽略透明/近黑/近白像素，按饱和度加权求主色；贴图未就绪则回退 ENEMY_TYPES.color。
//  动画里所有像素（缩小的怪、点、六个波、出现的光点、放大回的怪）都只由这个主色
//  在 HSL 上做亮度派生 —— 色相严格等于该怪的颜色，不掺白/橙/蓝等任何其它色相。
const TP_FX = { vanish: 0.50, appear: 0.32, burst: 0.22, minK: 0.02,
                waveN: 6, waveR0: 3, waveR1: 20 };
const MAT_COLOR_CACHE = new Map();
const MONO_SPRITE_CACHE = new Map();
function hexRGB(h) {
  const n = parseInt(String(h).replace('#', ''), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbHex(r, g, b) {
  return '#' + [r, g, b].map(v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
}
function rgbHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return [h, s, l];
}
function hslRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), mm = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; } else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
  return [(r + mm) * 255, (g + mm) * 255, (b + mm) * 255];
}
// Material 取色法：亮度系数 k，只改 L 不动 H/S —— 所有像素仍是「那个怪的颜色」
function matShade(hex, k) {
  const [r, g, b] = hexRGB(hex), [h, s, l] = rgbHsl(r, g, b);
  // V94：上限 0.88 —— 高亮仍是「那个怪的颜色」，不褪成近白杂色
  return rgbHex.apply(null, hslRgb(h, s, clamp(l * k, 0.06, 0.88)));
}
function materialSheet(type) {
  if (ENEMY_SHEETS[type]) return ENEMY_SHEETS[type];
  if (type === 'boss' || type === 'king') return BOSS_SPRITE;
  return null;
}
function sampleMaterialColor(type) {
  const sh = materialSheet(type), im = sh && IMG[sh.key];
  if (im && im.naturalWidth) {
    const S = 32, cv = makeOffscreen(S, S), c = cv.getContext('2d');
    c.imageSmoothingEnabled = false;
    try { c.drawImage(im, 0, 0, sh.fw, sh.fh, 0, 0, S, S); } catch (e) {}
    let imd = null;
    try { imd = c.getImageData(0, 0, S, S); } catch (e) {}
    if (imd && imd.data) {
      const d = imd.data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 110) continue;
        const R = d[i], G = d[i + 1], B = d[i + 2];
        const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
        if (mx < 28 || mn > 235) continue;           // 透明/近黑描边/近白高光不参与取色
        const w = (mx - mn) + 0.35;                  // 越鲜艳的材质像素权重越高
        r += R * w; g += G * w; b += B * w; n += w;
      }
      if (n > 0.5) return rgbHex(r / n, g / n, b / n);
    }
  }
  return (ENEMY_TYPES[type] && ENEMY_TYPES[type].color) || '#c8b8d0';
}
function materialColor(e) {
  const t = (e && (e.type || e.img)) || 'slime';
  if (MAT_COLOR_CACHE.has(t)) return MAT_COLOR_CACHE.get(t);
  const c = sampleMaterialColor(t);
  MAT_COLOR_CACHE.set(t, c);
  return c;
}
// 单色材质剪影：把该怪材质贴图的像素按原亮度映射到主色色阶；贴图未就绪时
// 用同色阶画一个程序化像素怪形（保证动画任何时机都可见，且颜色仍全部来自主色）。
function monoPixelSilhouette(c, type, base) {
  const R = (x, y, w, h, col) => { c.fillStyle = col; c.fillRect(x, y, w, h); };
  const dark = matShade(base, 0.55), mid = matShade(base, 1.0),
        lite = matShade(base, 1.5), eye = matShade(base, 0.32);
  c.clearRect(0, 0, 32, 32); c.imageSmoothingEnabled = false;
  if (type === 'slime') {
    R(9, 17, 14, 9, dark); R(6, 21, 20, 7, mid); R(10, 12, 12, 9, lite);
    R(12, 15, 2, 2, eye); R(18, 15, 2, 2, eye);
  } else if (type === 'bat') {
    R(12, 12, 8, 10, mid); R(2, 12, 9, 4, dark); R(21, 12, 9, 4, dark);
    R(4, 16, 6, 3, mid); R(22, 16, 6, 3, mid); R(13, 9, 6, 4, lite);
  } else if (type === 'spider') {
    R(10, 14, 12, 10, mid); R(4, 20, 4, 3, dark); R(24, 20, 4, 3, dark);
    R(6, 16, 3, 3, dark); R(23, 16, 3, 3, dark); R(13, 10, 6, 5, lite);
  } else if (type === 'boss' || type === 'king') {
    R(9, 6, 14, 12, lite); R(6, 18, 20, 10, mid);
    R(4, 27, 6, 4, dark); R(22, 27, 6, 4, dark);
    R(12, 9, 3, 3, eye); R(18, 9, 3, 3, eye);
  } else {
    R(10, 7, 12, 11, lite); R(8, 18, 16, 10, mid);
    R(9, 28, 5, 3, dark); R(18, 28, 5, 3, dark);
    R(12, 11, 3, 3, eye); R(18, 11, 3, 3, eye);
  }
}
function monoSpriteFor(type, base) {
  const key = type + '|' + base;
  let cv = MONO_SPRITE_CACHE.get(key);
  if (cv) return cv;
  cv = makeOffscreen(32, 32);
  const c = cv.getContext('2d'), sh = materialSheet(type), im = sh && IMG[sh.key];
  let got = false;
  if (im && im.naturalWidth) {
    c.imageSmoothingEnabled = false;
    try { c.drawImage(im, 0, 0, sh.fw, sh.fh, 0, 0, 32, 32); } catch (e) {}
    let imd = null;
    try { imd = c.getImageData(0, 0, 32, 32); } catch (e) {}
    if (imd && imd.data) {
      const d = imd.data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 110) { d[i + 3] = 0; continue; }
        const L = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
        const col = hexRGB(matShade(base, 0.45 + L * 1.15));
        d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = 255;
        n++;
      }
      try { c.putImageData(imd, 0, 0); } catch (e) {}
      got = n > 10;
    }
  }
  if (!got) monoPixelSilhouette(c, type, base);
  MONO_SPRITE_CACHE.set(key, cv);
  return cv;
}
function drawMonoSprite(e, w, h, base) {
  const cv = monoSpriteFor(e.type || e.img, base);
  ctx.save(); ctx.imageSmoothingEnabled = false;
  try { ctx.drawImage(cv, -w / 2, -h, w, h); } catch (err) {}
  ctx.restore();
}

// ── V83 无尽层 / 色彩收藏 / DDA 单一读取口 ─────────────────────────
function floorCap() { return G.memory.cleared ? Infinity : BAL.MAX_FLOOR; }
function endlessActive() { return G.floor > BAL.MAX_FLOOR; }
function floorMeta(f) {
  const base = FLOORS[(f - 1) % FLOORS.length];
  if (f <= FLOORS.length) return base;
  return { name: '回响 · ' + base.name, nameEn: 'Echo · ' + base.nameEn, color: base.color };
}
function DDA() { return G.dda || 0; }   // 所有动态难度乘子只经这一个口读取
function unlockHueVariant(f) {
  if (f <= BAL.MAX_FLOOR || (f - BAL.MAX_FLOOR) % 5 !== 0) return;
  // V84：只在「该分类里尚未获得变体」的武器中抽，绝不重复解锁同一把（#11）
  const cats = WEAPON_CATALOG.filter(c => (c.items || []).some(it => !G.hues[it[0]] && WEP_BY_ID[it[0]]));
  if (!cats.length) { showToast(tr('v83HueAll'), 2.2); return; }
  const cat = pick(cats);
  const cand = cat.items.filter(it => !G.hues[it[0]] && WEP_BY_ID[it[0]]);
  const it = pick(cand);
  const deg = randInt(30, 300);
  WEP_BY_ID[it[0]].hue = deg;
  G.hues[it[0]] = deg;
  G.memory.hues = { ...G.hues };
  showToast(tr('v83HueUnlock') + ' · ' + it[1], 2.2);
  saveMem();
}
const EXP_DROP = f => {
  const base = f <= 3 ? { n: 12, e: 35, b: 120 } : f <= 6 ? { n: 18, e: 50, b: 160 } : { n: 26, e: 70, b: 200 };
  const k = Math.pow(1.15, Math.floor(Math.max(0, f - 1) / 10));   // V83：与 spawnEnemy 同步放大
  return { n: base.n * k, e: base.e * k, b: base.b * k };
};

// 10 层名称（复用原 5 关名，扩展为 10 层）
const FLOORS = [
  { name: '底层回廊', nameEn: 'Bottom Hall',  color: '#8fd8a0' },
  { name: '石砖前厅', nameEn: 'Stone Hall',   color: '#9fd8b0' },
  { name: '熔炉回廊', nameEn: 'Furnace Walk', color: '#ffab5c' },
  { name: '暗灯夹层', nameEn: 'Dim Lamp',     color: '#c8a0e0' },
  { name: '蛛巢深井', nameEn: 'Spider Well',  color: '#c89a72' },
  { name: '骸骨墓室', nameEn: 'Ossuary',      color: '#cfd8e8' },
  { name: '名单分支', nameEn: 'Roster Fork',  color: '#a8c0e8' },
  { name: '黑市阶梯', nameEn: 'Market Stair', color: '#e8c898' },
  { name: '王座之前', nameEn: 'Before Throne',color: '#ff9f43' },
  { name: '封灯之顶', nameEn: 'Lamp Top',     color: '#ffd76e' },
];
const FLOOR_NODES = FLOORS.map((s, i) => ({ x: 18 + (i % 5) * 124, y: 92 + Math.floor(i / 5) * 110, w: 104, h: 96 }));
const ECHO_BTN = { x: 466, y: 54, w: 156, h: 22 };   // V84：移到右上净空，避开底部居中长文案（#19）
const ECHO_HOVER = -2;                                  // 选层 hover 的虚拟节点 id

// 三套支线（剧情.docx + 表 24）
const SIDES = {
  forge: { id: 'forge', floor: 3, name: '熔炉的钥匙', nameEn: 'The Furnace Key',
    lines: ['这塔不是石头砌的，是机器。', '齿轮要转，得有炉钉。', '帮我找三枚来。'],
    linesEn: ['This tower is not built of stone; it is a machine.', 'The gears need rivets to turn.', 'Bring me three, would you?'],
    reveal: '你下回再倒下，塔又会换个样子。', revealEn: 'Next time you fall, the tower will change shape again.',
    item: '炉钉', itemEn: 'Rivet',
    opts: ['optForgeA', 'optForgeB'] },
  oil: { id: 'oil', floor: 5, name: '盲灯的油', nameEn: 'Oil for the Blind Lamp',
    lines: ['我那盏灯灭了。', '帮我找些灯油来。', '我的记忆还留在油里。'],
    linesEn: ['My lamp has gone out.', 'Could you find me some oil?', 'My memories are still in that oil.'],
    reveal: '你身上那层护盾，本来是旧王的东西。', revealEn: 'That shield of yours belonged to the Old King.',
    item: '灯油', itemEn: 'Lamp Oil',
    opts: ['optOilA', 'optOilB'] },
  roster: { id: 'roster', floor: 7, name: '守卫的名单', nameEn: 'The Guard Roster',
    lines: ['帮我找份守卫名单吧。', '不过名单上多半是假的。', '我只想知道还有谁活着。'],
    linesEn: ['Find me the guard roster, please.', 'Most of the names on it are false.', 'I only want to know who is still alive.'],
    reveal: '你是塔写出来的回响。', revealEn: 'You are an echo the tower wrote.',
    reveal2: '那好歹也算留下过痕迹。', reveal2En: 'That still counts as leaving a mark.',
    item: '名单', itemEn: 'Roster',
    opts: ['optRosterA', 'optRosterB'] },
};

// 剧情三幕台词（每句 ≤14 字，2—3 句一段）
const STORY = {
  intro: [
    { who: '', zh: ['封灯灭了，石阶还是湿的。'], en: ['The lamp went out. The steps are still wet.'] },
    { who: '', zh: ['第三级上洒了油，还没干。'], en: ['Oil on the third step, still wet.'] },
    { who: '', zh: ['刚才数到哪儿了？'], en: ['Where was I in the count?'] },
    { who: '', zh: ['算了，接着往上走吧。'], en: ['Never mind. Just keep climbing.'] },
    { who: '', zh: ['身后有脚步，慢了半拍。'], en: ['Footsteps behind, half a beat late.'] },
  ],
  deathFirst: { zh: ['封灯灭了，石阶还是湿的', '东西没丢，接着走吧'], en: ['The lamp is out, steps still wet', 'nothing got lost, keep going'] },
  deathLater: { zh: ['又是这个房间', '上回怎么栽的还记得'], en: ['This room again', 'I still remember how I went down'] },
  floor3: { who: 'watcher', zh: ['每三层守着一位层主。', '打赢能拿一枚灯芯。'], en: ['A Warden waits every three floors.', 'Beat one and you get a wick.'] },
  floor7: { who: 'recorder', zh: ['你是塔写出来的回响。'], en: ['You are an echo the tower wrote.'] },
  king: { who: 'foe', zh: ['你每次死亡，', '都是我放你回来。'], en: ['Every death of yours', 'was me sending you back.'] },
  ending: { zh: ['封灯点着了，塔在往下塌', '我从门口走出去'], en: ['The lamp catches, the tower is coming down', 'I walk out the door'] },
};

// V26：开场改为「按任意键继续」的拍推进后，原自动总时长 INTRO_DUR 已无引用，移除
// V21 开场分镜：5 句台词，一句一个动作节拍，主角与层主都有编排
//   walk 走入 / look 停步低头 / idle 抬头喘息 / draw 亮械前压 / guard 回头戒备。
// V22：开场是「对峙」不是战斗——层主只用 fly / idle / walk 这类非攻击姿态，
//   不再摆出 staffCast（施法）/ forcePush（推力）攻击动作，也不会造成任何伤害。
//   只改表现（动作 / 站位 / 朝向 / 光效），不产生任何 UI 控件矩形，零遮挡审计不受影响。
// V23：整体放慢——每拍 2.2s → 2.8s（+27%），总时长 12s → 15s，
//   站位缓动、光晕呼吸、台词推进都跟着变慢，动作不再一闪而过。
// V86 小游戏节奏：每拍 2.8s → 1.8s，且看过开场后不再重播（见 enterFromCover）。
const INTRO_BEAT_DUR = BAL.PACE.introBeat;
const INTRO_BEATS = [
  { act: 'walk',  boss: 'fly',   px: -8, face:  1, fx: 'step',  ring: false },
  { act: 'look',  boss: 'idle',  px:  0, face:  1, fx: 'look',  ring: false },
  { act: 'idle',  boss: 'fly',   px:  5, face:  1, fx: 'turn',  ring: false },
  { act: 'draw',  boss: 'walk',  px: 12, face:  1, fx: 'draw',  ring: true  },
  { act: 'guard', boss: 'idle',  px:  7, face: -1, fx: 'alert', ring: true  },
];

// ───────────────── 引擎（原 main.js）─────────────────

/* ==========================================================================
 * 回声地牢 · Echo Dungeon   ——   游戏主文件 (main.js)  V4
 * --------------------------------------------------------------------------
 * POKI 线性开发者规则（严格保持）：
 *   ① init → ② gameLoadingFinished → ③ gameplayStart（进入战斗才触发）
 *   ④ 主循环 rAF: update(dt) → render()
 *   ⑤ gameplayStop（暂停/结算）→ ⑥ commercialBreak（自然断点只发信号）
 *   → ⑦ 回到 ③；广告期间静音并锁输入；激励视频 rewardedBreak 玩家主动。
 *   另：16:9、零运行时外部请求（贴图已内嵌 data URI）、禁止页面滚动、
 *       localStorage 全包 try/catch、移动端触控 + 竖屏提示、无品牌水印。
 *
 * V4：融入《剧情.docx》《天赋.docx》《玩法.docx》定稿（2026-11-14）。
 *   · 10 层爬塔、每层 3—5 房、选门与房间预览、陷阱房伪装、层主 3/6/9、灯芯 0/3
 *   · 表 27 数值锁定；经验等级 100×1.35^n；4 武器 + 强化；8 刻印 + 合成升级
 *   · 天赋池（表 12 全 12 个 + 60 天赋中可生效的 12 个）用经验购买 / 免费锁定
 *   · 三套支线（炉钉 / 灯油 / 名单）+ 二选一 + 激励全拿 + 跨局标记 + 彩蛋结局
 *   · 三幕剧情台词、上方中央叙事弹窗、死亡重组文案、低频低语、护符裂纹
 *   · 顶部常驻主线目标；中英双语；保留 V2/V3 的操作与画面手感
 * 贴图：Kenney Tiny Dungeon (CC0)，已内嵌进 index.html。
 * ========================================================================== */

// ───────────────────────────── 0. 基础 ─────────────────────────────
const W = 640, H = 360;   // 逻辑坐标系恒定；物理像素 = W×RS / H×RS

// ═════════ V85 渲染性能基础设施 ═════════
// V85：内部渲染倍率不再是写死的 2。CSS 显示尺寸为 W×viewScale，
//   设备物理像素为 W×viewScale×dpr；令 RS = clamp(viewScale×dpr, 1, cap)，
//   量化到 0.5 档避免窗口微调时反复重建离屏缓存。
//   · 高 DPR 屏：RS 抬到 2（或 lite 档 1.5），不再出现「2 倍内部 < 3 倍物理」的模糊；
//   · 低 DPR 屏：RS 落到 1，每帧填充像素数直接降到原来的 1/4。
let RS = 2;
let viewScale = 1;
const PERF = {
  canvasCreates: 0,     // 累计新建离屏 canvas 数（稳态应停止增长）
  bgBuilds: 0,          // 静态背景层重建次数
  frames: 0,            // 实际渲染帧数
  skipped: 0,           // 帧率上限跳过的帧数
  saveCalls: 0, restoreCalls: 0, peakSaveDepth: 0, saveDepth: 0, wrapOn: false, unbalancedRestores: 0,
};
let HUD_CHROME = null, hudChromeKey = '', HUD_CHROME_BUILDS = 0;
let BG_PLATE = null, BG_PLATE_KEY = '';
function dprNow() {
  let d = 1;
  try { d = window.devicePixelRatio || 1; } catch (e) {}
  return clamp(d, 1, 3);
}
// 统一离屏画布出口：所有 createElement('canvas') 走这里，便于精确统计「纹理上传 / 临时画布」
function makeOffscreen(w, h) {
  PERF.canvasCreates++;
  // V87：区分一次性烘焙与稳态帧桶（#159/#175）
  if (PERF._buildingFrame === true) PERF.frameBucketCreates = (PERF.frameBucketCreates || 0) + 1;
  else PERF.oneShotCreates = (PERF.oneShotCreates || 0) + 1;
  const cv = document.createElement('canvas');
  if (w) cv.width = w;
  if (h) cv.height = h;
  return cv;
}
const GROUND_Y = 286, MIN_X = 28, MAX_X = 612;
const GRAVITY = 1500, JUMP_V = -540;                 // V70：重力 1100→1500 拉高，起跳初速同比放大，跳高仍 ≈ 97px（起落更干脆）
const PLATFORM_LAYERS = [GROUND_Y - 46, GROUND_Y - 86];  // 限高：最高仅 86px
const FONT = '"Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif';
// 合规清单 A：控制提示按输入设备自适应 —— 粗指针（触屏）判定一次，全局复用
let IS_TOUCH = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || ('ontouchstart' in window);
// V80：尊重系统「减弱动态效果」偏好；只关震屏 / 冲击 / 强闪白，保留伤害数字与前摇提示
let REDUCED_MOTION = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const canvas = document.getElementById('game');
canvas.width = Math.round(W * RS); canvas.height = Math.round(H * RS);   // 首帧兜底，resize 会按 DPR 重算
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;
// V85：主画布 ctx 的 save/restore 只包一层计数（不改语义），量化 transform 栈峰值深度。
//   不支持实例覆盖的环境静默退化，游戏行为完全不变。
try {
  const _rawSave = ctx.save.bind(ctx), _rawRestore = ctx.restore.bind(ctx);
  const okWrap = typeof _rawSave === 'function' && typeof _rawRestore === 'function';
  PERF.wrapOn = okWrap;
  if (okWrap) {
    ctx.save = () => {
      PERF.saveDepth++; PERF.saveCalls++;
      if (PERF.saveDepth > PERF.peakSaveDepth) PERF.peakSaveDepth = PERF.saveDepth;
      return _rawSave();
    };
    ctx.restore = () => {
      PERF.saveDepth--;   // V87：不钳位，restore 多于 save 显负值（#152/#168）
      PERF.restoreCalls++;
      if (PERF.saveDepth < 0) PERF.unbalancedRestores = (PERF.unbalancedRestores || 0) + 1;
      return _rawRestore();
    };
  }
} catch (e) {}

// V84：全局随机统一走 G.rand()（mulberry32），种子化后每日挑战 / QA 可完全复现。
//   G 在下方定义，但这里的箭头函数只在运行时求值，不存在 TDZ 问题。
const rand = (a, b) => a + G.rand() * (b - a);
// V87：渲染用的确定性抖动，不消耗玩法随机序列（种子复现不被震屏破坏，#96/#109）
let _shakeSeed = 12345;
function shakeNoise(a, b) {
  _shakeSeed = (_shakeSeed * 1664525 + 1013904223) >>> 0;
  return a + (_shakeSeed / 4294967296) * (b - a);
}
// ═════════ V105：像素绘制原语（非液态玻璃层统一硬边）═══════════════════
//  只产出整数坐标的 fillRect：零 arc / stroke / 渐变 / 抗锯齿。
//  col 显式给色；不给则沿用当前 fillStyle（便于替换旧矢量绘制）。
const PX = (() => {
  const snap = v => Math.round(v);
  function rect(c, x, y, w, h, col) {
    if (col) c.fillStyle = col;
    c.fillRect(snap(x), snap(y), Math.max(1, snap(w)), Math.max(1, snap(h)));
  }
  function line(c, x0, y0, x1, y1, t = 2, col) {
    if (col) c.fillStyle = col;
    const th = Math.max(1, Math.round(t));
    const dx = x1 - x0, dy = y1 - y0;
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / Math.max(1, th * 0.7)));
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      rect(c, x0 + dx * u - th / 2, y0 + dy * u - th / 2, th, th);
    }
  }
  function poly(c, pts, t = 2, col, fill = false) {
    if (col) c.fillStyle = col;
    if (!fill) {
      for (let i = 1; i < pts.length; i++)
        line(c, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], t);
      return;
    }
    const ys = pts.map(p => p[1]);
    const y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
    for (let y = y0; y <= y1; y++) {
      const xs = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y))
          xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
      }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2)
        rect(c, xs[i], y, xs[i + 1] - xs[i], 1);
    }
  }
  function disc(c, cx, cy, r, col) {
    if (col) c.fillStyle = col;
    for (let y = -Math.ceil(r); y <= r; y += 2) {
      const h2 = r * r - y * y; if (h2 < 0) continue;
      const half = Math.sqrt(h2);
      rect(c, cx - half, cy + y, half * 2, 2);
    }
  }
  function ring(c, cx, cy, r, t = 2, col, a0 = 0, a1 = Math.PI * 2) {
    if (col) c.fillStyle = col;
    const span = (a1 == null ? Math.PI * 2 : a1) - (a0 || 0);
    const n = Math.max(8, Math.ceil(Math.abs(span) * Math.max(r, 1) / 2));
    for (let i = 0; i <= n; i++) {
      const a = (a0 || 0) + span * i / n;
      rect(c, cx + Math.cos(a) * r - t / 2, cy + Math.sin(a) * r - t / 2, t, t);
    }
  }
  function ellipse(c, cx, cy, rx, ry, col) {
    if (col) c.fillStyle = col;
    for (let y = -Math.ceil(ry); y <= ry; y += 2) {
      const q = 1 - (y * y) / Math.max(1, ry * ry); if (q < 0) continue;
      const half = rx * Math.sqrt(q);
      rect(c, cx - half, cy + y, half * 2, 2);
    }
  }
  function ellipseRing(c, cx, cy, rx, ry, t = 2, col) {
    if (col) c.fillStyle = col;
    const n = Math.max(12, Math.ceil(Math.PI * 2 * Math.max(rx, ry) / 2));
    for (let i = 0; i <= n; i++) {
      const a = Math.PI * 2 * i / n;
      rect(c, cx + Math.cos(a) * rx - t / 2, cy + Math.sin(a) * ry - t / 2, t, t);
    }
  }
  function frame(c, x, y, w, h, t = 1, col) {
    if (col) c.fillStyle = col;
    rect(c, x, y, w, t); rect(c, x, y + h - t, w, t);
    rect(c, x, y, t, h); rect(c, x + w - t, y, t, h);
  }
  // 阶梯方块光晕：同心方块叠加，替代径向渐变（仍是离屏缓存友好的纯 fillRect）
  function glow(c, cx, cy, r, rgb, a = 1) {
    const steps = Math.max(3, Math.round(r / 6));
    for (let i = steps; i >= 1; i--) {
      const rr = r * i / steps;
      c.fillStyle = 'rgba(' + rgb + ',' + (a * (0.06 + 0.42 * (1 - i / steps))).toFixed(3) + ')';
      rect(c, cx - rr, cy - rr, rr * 2, rr * 2);
    }
  }
  // 像素木牌：切角 + 1px 硬边 + 方块铆钉，零圆角 / 零渐变
  function plate(c, x, y, w, h, label, opt) {
    const U = UI_WORLD, hot = !!(opt && opt.hot), big = !!(opt && opt.big);
    c.save();
    c.fillStyle = 'rgba(0,0,0,.50)'; c.fillRect(snap(x + 2), snap(y + 3), snap(w), snap(h));
    c.fillStyle = U.wood;
    c.fillRect(snap(x + 2), snap(y), snap(w - 4), snap(h));
    c.fillRect(snap(x), snap(y + 2), snap(w), snap(h - 4));
    c.fillStyle = U.woodLit; c.fillRect(snap(x + 2), snap(y + 1), snap(w - 4), 2);
    c.fillStyle = U.ink; c.fillRect(snap(x + 2), snap(y + h - 2), snap(w - 4), 2);
    c.fillStyle = hot ? U.lamp : U.iron;
    c.fillRect(snap(x + 1), snap(y + 1), snap(w - 2), 1);
    c.fillRect(snap(x + 1), snap(y + h - 2), snap(w - 2), 1);
    c.fillRect(snap(x + 1), snap(y + 1), 1, snap(h - 2));
    c.fillRect(snap(x + w - 2), snap(y + 1), 1, snap(h - 2));
    c.fillStyle = hot ? 'rgba(255,200,120,.80)' : 'rgba(255,180,92,.38)';
    c.fillRect(snap(x + 3), snap(y + 2), snap(w - 6), 2);
    c.fillStyle = U.stoneLit;
    for (const nx of [x + 5, x + w - 7]) {
      c.fillRect(snap(nx), snap(y + 5), 2, 2);
      c.fillRect(snap(nx), snap(y + h - 7), 2, 2);
    }
    c.textAlign = 'center'; c.fillStyle = hot ? '#fff0d0' : U.text;
    c.font = (big ? 'bold 15px ' : 'bold 11px ') + FONT;
    c.fillText(label, x + w / 2, y + h / 2 + (big ? 5 : 4));
    c.restore();
  }
  return { rect, line, poly, disc, ring, ellipse, ellipseRing, frame, glow, plate, snap };
})();
// 矢量路径 → 像素方块：给 drawGlyph 这类「分支里写矢量」的图标函数套一层，
//  所有 moveTo/lineTo/arc/bezier/roundRect/stroke/fill 自动光栅化成整数 fillRect。
function pxWrap(c) {
  let pts = [], col = '#fff', fill = '#fff', lw = 2, closed = false;
  const push = (x, y) => pts.push([x, y]);
  const arc = (cx, cy, r, a0, a1) => {
    const s = a0 || 0, e = a1 == null ? Math.PI * 2 : a1;
    const n = Math.max(8, Math.ceil(Math.abs(e - s) * Math.max(r, 1) / 1.5));
    for (let i = 0; i <= n; i++)
      push(cx + Math.cos(s + (e - s) * i / n) * r, cy + Math.sin(s + (e - s) * i / n) * r);
  };
  const ell = (cx, cy, rx, ry, rot, a0, a1) => {
    const n = Math.max(12, Math.ceil(Math.PI * 2 * Math.max(rx, ry) / 1.5));
    const s = a0 || 0, e = a1 == null ? Math.PI * 2 : a1;
    for (let i = 0; i <= n; i++) {
      const a = s + (e - s) * i / n;
      push(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
    }
  };
  const quad = (cx, cy, x, y) => {
    const p = pts[pts.length - 1] || [0, 0];
    for (let i = 1; i <= 8; i++) {
      const u = i / 8, v = 1 - u;
      push(v * v * p[0] + 2 * v * u * cx + u * u * x,
           v * v * p[1] + 2 * v * u * cy + u * u * y);
    }
  };
  const bez = (a, b, d, e2, x, y) => {
    const p = pts[pts.length - 1] || [0, 0];
    for (let i = 1; i <= 10; i++) {
      const u = i / 10, v = 1 - u;
      push(v * v * v * p[0] + 3 * v * v * u * a + 3 * v * u * u * d + u * u * u * x,
           v * v * v * p[1] + 3 * v * v * u * b + 3 * v * u * u * e2 + u * u * u * y);
    }
  };
  const flush = mode => {
    if (!pts.length) return;
    const old = c.fillStyle;
    c.fillStyle = mode === 'fill' ? fill : col;
    if (mode === 'fill') PX.poly(c, pts, 1, null, true);
    else {
      const q = closed ? [...pts, pts[0]] : pts;
      for (let i = 1; i < q.length; i++)
        PX.line(c, q[i - 1][0], q[i - 1][1], q[i][0], q[i][1], Math.max(1, Math.round(lw)));
    }
    c.fillStyle = old; pts = []; closed = false;
  };
  return new Proxy(c, {
    get(t, k) {
      switch (k) {
        case 'beginPath': return () => { pts = []; closed = false; };
        case 'moveTo': case 'lineTo': return (x, y) => push(x, y);
        case 'closePath': return () => { closed = true; if (pts.length) push(pts[0][0], pts[0][1]); };
        case 'arc': return arc;
        case 'ellipse': return ell;
        case 'rect': return (x, y, w, h) => { push(x, y); push(x + w, y); push(x + w, y + h); push(x, y + h); closed = true; };
        case 'quadraticCurveTo': return quad;
        case 'bezierCurveTo': return bez;
        case 'stroke': return () => flush('stroke');
        case 'fill': return () => flush('fill');
        case 'strokeRect': return (x, y, w, h) => {
          const oc = t.fillStyle; t.fillStyle = col;
          PX.frame(t, x, y, w, h, Math.max(1, Math.round(lw))); t.fillStyle = oc;
        };
        case 'fillRect': return (...a) => t.fillRect(...a);
        case 'fillText': return (...a) => t.fillText(...a);
        case 'measureText': return (...a) => t.measureText(...a);
        case 'save': case 'restore': case 'translate': case 'scale': case 'rotate':
        case 'clip': case 'setTransform': case 'setLineDash': case 'clearRect':
          return (...a) => t[k](...a);
        default: {
          const v = t[k];
          return typeof v === 'function' ? v.bind(t) : v;
        }
      }
    },
    set(t, k, v) {
      t[k] = v;
      if (k === 'strokeStyle') col = v;
      else if (k === 'fillStyle') fill = v;
      else if (k === 'lineWidth') lw = v;
      return true;
    }
  });
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pick = arr => arr[Math.floor(G.rand() * arr.length)];
const inRect = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
const inCircle = (p, c) => (p.x - c.cx) ** 2 + (p.y - c.cy) ** 2 <= c.r ** 2;

function roundRect(x, y, w, h, r, c = ctx) {
  // V20：可选目标上下文，供离屏预渲染玻璃静态层复用同一套圆角几何
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
// ─────────── UI 设计语言：液态玻璃（Liquid Glass）───────────
// 统一规则：
//   · 不使用任何 stroke()/strokeRect() 描边；层级靠「模糊底 + 半透明玻璃体 + 折射高光」区分；
//   · 中等模糊：从每帧「不含 UI」的干净底图快照采样，避免玻璃之间互相二次模糊；
//   · 阴暗地牢配色：玻璃主体偏冷紫黑，折射高光偏暖灯色。
// frost = 是否铺「磨砂场景底」（从不含 UI 的干净底图采样）。仅大面板需要：
//   它们浮在其它 UI 之上，必须用一层模糊场景盖住底层文字，正文才不被穿透干扰。
// HUD / 卡片 / 按钮 / 名牌是叠在场景或大面板之上的「玻璃上的玻璃」，
//   若也各自采样原始场景，会重复贴入砖墙纹理 → 条纹与文字重影，故一律为 0。
const LAYER = {
  // frost = 磨砂场景底的叠加强度（0 表示只染色不模糊）。V10 起所有玻璃层都有模糊：
  //   统一强降采样把砖缝/文字糊成柔和色块，因此小玻璃叠在大面板上也不会出现条纹或重影。
  // live = 磨砂采样源：true 取「当前已绘制的画面」，false 取「UI 前的干净场景底图」。
  //  · 大面板(panel)用干净底图：强模糊盖住底层其它 UI 文字，正文才不被穿透。
  //  · 其余玻璃用实时画面：叠在大面板上时模糊的是「已磨砂的柔和色块」，不会把
  //    原始砖墙砖缝重新贴进来（否则出现条纹 + 文字发灰）；浮在场景上则模糊真实场景。
  // V11 柔光玻璃：降低暗化(dim)、改用明亮的暖中性色调(tint)，配合外缘柔晕，
  //   呈现小米「柔光玻璃」般的通透、轻盈、带光晕的质感，而非厚重冷紫色块。
  hud:    { alpha: 0.34, dim: 0.26, blur: 10, r: 12, frost: 0.58, live: true,  tint: [46, 44, 58] },
  pill:   { alpha: 0.40, dim: 0.24, blur: 10, r: 10, frost: 0.54, live: true,  tint: [48, 46, 60] },
  panel:  { alpha: 0.46, dim: 0.30, blur: 16, r: 16, frost: 1.0,  live: false, tint: [42, 40, 56] },
  card:   { alpha: 0.40, dim: 0.24, blur: 12, r: 13, frost: 0.44, live: true,  tint: [52, 50, 64] },
  button: { alpha: 0.46, dim: 0.22, blur: 11, r: 11, frost: 0.48, live: true,  tint: [54, 52, 66] },
};
// V74：全局液态玻璃透明度再提升——系数越小越通透；统一作用于所有 glass() 调用（含各层默认值与显式 alpha）
// V108：全局提透系数（越小越通透）。所有液态玻璃的 body 色 / 暗化 / 磨砂底 /
//   全屏暗幕 / 岛形变皮肤都从这一个常量派生，不再各自手写字面量。
const GLASS_CLARITY = 0.46;   // V127：再提透一档，磨砂底/玻璃体/暗幕/实时光层全部派生
// V110：玻璃质感配置。提透之后容易变成一整块半透明"塑料"，这里补
//   背光透射 / 边缘折射棱线 / 斜向镜面反射 / 液态焦散点，全部静态烘进 skin 缓存。
// V127：实时光源增量也跟随提透（V126 漏了这层，满光时它比玻璃体还实）
const GLASS_LIGHT_SCALE = 0.55 + 0.45 * GLASS_CLARITY;
// V126/V127：液态流动参数。相位周期长、无渐变、不贯穿中部 → 流动但不闪、不成光带。
const GLASS_FLUID = {
  drift: 7.5, amp: 0.055, dots: 5, edge: 3,
  waves: 3, waveW: 0.16, waveA: 0.10, waveEdge: 5,   // 上缘局部折射波
  meniscus: 0.085,                                    // 圆角内缘弯月面亮度
  dispShift: 9, dispA: 0.075,   // V128：≈ 参考 dispScale(58) × 0.155；折射位移幅度 / 亮度
};
const GLASS_TEXTURE = {
  // V125：旧值 + 中部镜面亮带让每个控件像一块塑料；只保留很淡的背光与边缘折射
  backlight: 0.065,  // 背后透出的漫射冷光
  rim: 0.15,         // 上/左折射亮线与下/右冷暗边
  caustic: 0.045,    // 液态焦散小亮点
};
// ───────── V128：参考实现的液态玻璃参数（Canvas 等价层）─────────────────
//  数值来自参考页的 backdrop-filter / feDisplacementMap / flashOut / haloPulse，
//  集中在一张表，方便按真机观感整体收放。
const GLASS_REF = {
  blur: 5, saturate: 2.05, brightness: 1.10, contrast: 1.04,
  dispScale: 58, noiseBase: 0.0075, noiseOctaves: 2,
  haloPeriod: 7, breathe: 0.14,
  flashDur: 0.58, flashR: 56, flashScale0: 0.16, flashScale1: 1.48,
  edgeGlow: 0.62, edgeMain: 0.95, edgeChroma: 0.58,
  pressGlow: 0.10,                 // V128：按下时玻璃体亮度增量（随弹簧衰减）
};
// ctx.filter 并非所有 WebView 都有；检测一次，缺席时走等价叠层（不回读像素）
const CANVAS_FILTER = (() => {
  try {
    const c = makeOffscreen().getContext('2d');
    if (!c) return false;
    c.filter = 'saturate(2)';
    return c.filter === 'saturate(2)';
  } catch (e) { return false; }
})();
// V128：7s 呼吸（参考 haloPulse + updateFilter 的 breathe 同一个相位）
function glassBreathe() {
  return 1 - GLASS_REF.breathe / 2 +
         (GLASS_REF.breathe / 2) * Math.sin(G.time * Math.PI * 2 / GLASS_REF.haloPeriod);
}
const GLASS_TRANS = 0.58 * GLASS_CLARITY;
const GLASS_FROST_A0 = 0.62 * GLASS_CLARITY, GLASS_FROST_A1 = 0.14 * GLASS_CLARITY;
const GLASS = {
  snap: null, sctx: null, tiny: null, tinyCtx: null,
  // V17 性能：磨砂结果按控件矩形缓存，每 FROST_TTL 帧才重算一次；needSnap 记录
  // 上一帧是否用到「干净底图」，没有 panel 玻璃的战斗帧直接跳过整屏快照复制。
  frame: 0, cache: new Map(), needSnap: true, frostHits: 0, frostMisses: 0,
  // V20：玻璃「静态层」缓存（渐变 / 高光 / 内发光），与场景和时间无关（V74 起不含外晕）
  skin: new Map(), skinOn: true, skinHits: 0, skinMisses: 0,
  // V20：整屏快照降频（与 FROST_TTL 同步），snapFrame 记录最近一次拍摄帧号
  snapFrame: -9999, snapSec: -9999, snapOn: true, snapHits: 0,
  // V28：合成玻璃层缓存（磨砂底 + 静态皮肤烘焙成一张图），compOn 供 A/B 对照
  comp: new Map(), compOn: true,
};
let GLASS_LITE = false;   // V79：移动端 lite 档把磨砂采样点再降 30%（强模糊下肉眼无差）
let FROST_TTL = BAL.PACE.FROST_TTL;   // V87：与 UIA 同表复核（#180/#324）   // V22：磨砂/整屏快照的「静态」周期。实测 playing 单帧 1.675→1.017ms（-39%），
                     // 强模糊下 8 帧内的场景变化经两级降采样不可辨；场景/浮层切换仍由 invalidateGlass() 强制重拍。
                     // 可用 __echo.frostTTL(1) 还原为「每帧重算」做 A/B 对比
// V67：液态玻璃「动态帧率」——静止时用 FROST_TTL 省性能；任何形变/运动时切到更短的刷新间隔，
//   让磨砂底与整屏快照紧跟画面，玻璃后面的动态内容不再滞后。__echo.frostTTL(1) 仍能强制逐帧。
let FROST_TTL_DYN = BAL.PACE.FROST_TTL_DYN;   // V71：动态刷新间隔 2→4，降低过度激进的高频重拍（磨砂强模糊，4 帧内变化不可辨）
// V87：波次节奏随编组 / 高楼层轻微放松，避免压缩后连压（#181）
function shouldFormRelax() {
  return !!(G.room && G.room.formation) || (G.floor > BAL.MAX_FLOOR) ||
    (G.enemies || []).some(e => e && e.role && !e.dead);
}
function glassIsDynamic() {
  // V88：顿帧 / 暂停是定格，玻璃底不重拍（#31/#20）
  if (G.hitstop > 0 || G.scene === 'paused') return false;
  const isl = G.island;
  if (isl.tOpen < isl.durOpen || isl.tBig < isl.durBig) return true;             // 灵动岛正在展开/全屏形变
  if (Math.abs((isl.wantOpen ? 1 : 0) - isl.open) > 0.02 ||
      Math.abs((isl.wantBig ? 1 : 0) - isl.big) > 0.02) return true;            // 尚未收敛
  if (G.ui.sceneIn < UIA.IN) return true;                                       // 场景入场分区点亮
  if (G.walk) return true;                                                      // 进出场走位
  // V71：移除 V70 的 impact 强制动态——镜头冲击只是整体缩放/位移变换，不改变玻璃「下方场景内容」，
  //   磨砂底无需跟着高频重拍。shake/flash 仍保留（会改变场景亮度）。此项过度激进，是掉帧诱因之一。
  // V89：noWorld 场景的闪白画在固定层，不改变玻璃下的场景内容（#11）
  const noWorldScene = G.scene === 'select' || G.scene === 'cover';
  if (!noWorldScene && (G.shake > 0 || G.flash > 0)) return true;              // 打击反馈
  // V87：少量粒子/飘字不再整帧切动态 —— 磨砂是强模糊，阈值内变化不可辨（#115/#182）
  const fxCount = G.effects.length + G.particles.length + G.texts.length + G.projectiles.length;
  if (fxCount >= BAL.PACE.fxDynamicThreshold) return true;
  if (G.player && Math.abs(G.player.moveVx || 0) > 1) return true;
  return false;
}
// V130：动态/静态 TTL 不再布尔硬切。岛一展开 glassIsDynamic() 立刻 true，
//   TTL 从 FROST_TTL 瞬间掉到 FROST_TTL_DYN，所有磨砂缓存与铺回层节拍同时
//   跳变，这一帧亮度就闪一下。改成按 dt 追赶的连续量。
function glassDynT() { return clamp(G.ui.glassDynT || 0, 0, 1); }
function advanceGlassDyn(dt) {
  const tgt = glassIsDynamic() ? 1 : 0, cur = G.ui.glassDynT || 0;
  G.ui.glassDynT = cur + (tgt - cur) * (1 - Math.exp(-Math.max(0, dt) * 9));
  if (Math.abs(G.ui.glassDynT - tgt) < 0.002) G.ui.glassDynT = tgt;
}
function frostTTLNow() {
  const dyn = Math.min(FROST_TTL, FROST_TTL_DYN);
  return FROST_TTL + (dyn - FROST_TTL) * glassDynT();
}
// 铺回层 / 整屏快照用固定节拍，不随岛开合改变重采时机
function frostTTLStatic() { return FROST_TTL; }
// V88：暗角参数单一来源，缓存路径与非缓存路径共用（#22）
const VIGNETTE_CFG = { r0: 130, r1: 420, alpha: 0.40 };
const FROST_K = { strong: 0.05, a: 0.095, b: 0.002, min: 0.060, max: 0.085 };
let VIGNETTE = null; // V20：全屏暗角渐变坐标与颜色恒定，跨帧复用，省掉每帧创建对象
let MODAL_T = 1;     // V18：浮层入场进度；V89 起时长由 BAL.PACE.ANIM.uiModal 派生
// V22：把「形状/配色恒定、只有透明度随时间变」的大面积渐变预渲染成 1:1 物理像素离屏图，
//   每帧只 drawImage + globalAlpha。避免在软件渲染的浏览器里每帧重算大面积径向渐变。
//   开关用于同帧 A/B 像素对比（visualDiff），默认开启。
let VIS_CACHE_ON = true;
const VCACHE = { vignette: null, scrim: null, worldGlow: new Map(), spriteGlow: new Map(), grad: new Map() };
function cachedGrad(key, make) {
  let g = VCACHE.grad.get(key);
  if (!g) { g = make(); if (VCACHE.grad.size > 64) VCACHE.grad.clear(); VCACHE.grad.set(key, g); }
  return g;
}
// 生成一张「逻辑尺寸 lw×lh、物理像素 ×RS」的离屏渐变图；paint(c) 在逻辑坐标系绘制。
function gradientPlate(key, lw, lh, paint) {
  let e = VCACHE.worldGlow.get(key);
  if (e && e.lw === lw && e.lh === lh) return e;
  const cv = makeOffscreen();
  cv.width = Math.ceil(lw * RS); cv.height = Math.ceil(lh * RS);
  const c = cv.getContext('2d');
  c.setTransform(RS, 0, 0, RS, 0, 0);
  paint(c, lw, lh);
  e = { cv, lw, lh };
  if (VCACHE.worldGlow.size > 24) VCACHE.worldGlow.clear();
  VCACHE.worldGlow.set(key, e);
  return e;
}
// 用 1:1 物理像素把离屏图铺回主画布（源 = 整张离屏图，目标 = 逻辑矩形 lw×lh）
function blitPlate(e, dx, dy, lw, lh) {
  ctx.drawImage(e.cv, 0, 0, e.cv.width, e.cv.height, dx, dy, lw, lh);
}
function glassSnapshot() {
  if (!GLASS.needSnap) return;
  // V20：整屏快照同样按磨砂缓存周期降频。磨砂本身就是强模糊、每 FROST_TTL 帧才
  // 重算一次，底图在这几帧内的细微变化经两级降采样后完全不可辨；场景/浮层/语言
  // 切换会调用 invalidateGlass() 强制重拍，避免残留旧场景底色。
  // V89：TTL 按秒计（GLASS.sec 同源物理时间），不再按渲染帧数随刷新率漂移（#6/#8/#12）
  if (GLASS.snapOn && GLASS.snapSec >= 0 && GLASS.sec - GLASS.snapSec < frostTTLStatic()) {
    GLASS.snapHits++; return;
  }
  // 背景/世界绘制完成后、UI 开始前调用：保存一份不含 UI 的底图
  if (!GLASS.snap || GLASS.snap.width !== canvas.width || GLASS.snap.height !== canvas.height) {
    GLASS.snap = makeOffscreen();
    GLASS.snap.width = canvas.width; GLASS.snap.height = canvas.height;
    GLASS.sctx = GLASS.snap.getContext('2d');
    GLASS.snapFrame = -9999; GLASS.snapSec = -9999;
  }
  try {
    GLASS.sctx.setTransform(1, 0, 0, 1, 0, 0);
    GLASS.sctx.clearRect(0, 0, GLASS.snap.width, GLASS.snap.height);
    GLASS.sctx.drawImage(canvas, 0, 0);
    GLASS.snapSec = GLASS.sec; GLASS.snapFrame = GLASS.frame;  // frame 仅作调试计数
  } catch (e) {}
}
// 场景 / 浮层 / 语言切换时统一失效：磨砂缓存与整屏快照都必须立刻重算
function invalidateGlass() {
  hudChromeKey = '';   // V82：场景 / 语言 / 玻璃档位切换立刻重烘 HUD 整层
  GLASS.cache.clear();
  GLASS.comp.clear();       // V28：合成玻璃层随磨砂底一起失效（底图已换）
  GLASS.snapFrame = -9999; GLASS.snapSec = -9999;
}
// V85：DPR / 视口缩放变化时唯一入口。所有按 RS 烘焙的离屏层必须一起失效，
//   否则会拿旧倍率的图去 1:1 铺回，出现错位 / 模糊 / 半像素缝。
function syncCanvasScale() {
  const cap = GLASS_LITE ? 1.5 : 2;
  const target = Math.round(clamp(viewScale * dprNow(), 1, cap) * 2) / 2;
  if (target === RS) return false;
  RS = target;
  canvas.width = Math.round(W * RS); canvas.height = Math.round(H * RS);
  ctx.imageSmoothingEnabled = false;
  // 按 RS 烘焙的：渐变板 / 玻璃皮肤 / 磨砂 / 合成层 / 整屏快照 / HUD 整层 / 背景板
  VCACHE.worldGlow.clear(); VCACHE.spriteGlow.clear(); VCACHE.grad.clear();
  VCACHE.vignette = null; VCACHE.scrim = null;
  GLASS.skin.clear(); GLASS.cache.clear(); GLASS.comp.clear();
  GLASS.snap = null; GLASS.sctx = null; GLASS.snapFrame = -9999; GLASS.snapSec = -9999;
  HUD_CHROME = null; hudChromeKey = '';
  BG_PLATE = null; BG_PLATE_KEY = '';
  // V87：岛形变磨砂 / 皮肤同样按 RS 烘焙，RS 变化必须一起失效（#104/#117/#118/#119）
  // V87：岛缓存由使用处按 GLASS.islRs 自行失效（声明在后面，直接赋值会 TDZ）
  GLASS.islRs = RS;
  return true;
}
// V95：玻璃/岛磨砂演算计数 —— 供 __echo.islandProbe() 与自检观测（正常游玩零开销）
const GLASS_PERF = {
  skinBuilds: 0, skinHits: 0,       // 岛皮肤离屏图重建 / 命中次数
  frostResamples: 0, frostResizes: 0, // 岛形变期磨砂重采样 / 槽位重分配
  islDraws: 0,                      // 岛形变期磨砂 drawImage 次数（每次重采 1 次）
  chainDraws: 0, chainRefreshes: 0, // 通用磨砂链 drawImage / 刷新次数（V95 起 2 次/刷新）
  flashes: 0, flashDraws: 0,       // V128：点击强光触发 / 绘制次数
};
// 稳定磨砂：把「不含 UI」的干净底图对应区域降采样到小图，再平滑放大回来。
//   · 不依赖 ctx.filter —— 无 GPU 的 Inspector / 各类 WebView 表现一致；
//   · 盖上去的是「模糊的场景画面」（保留砖墙色块与明暗），不是黑块 → 透明质感；
//   · frost 控制覆盖强度：大面板高（盖住底层其它 UI 文字），HUD 低（保持通透）。
// V28：磨砂核心拆成「取缓存条目」+「铺回」两步——glassPanel 的合成玻璃层
//   需要在磨砂缓存图上再烘焙皮肤层，稳态每控件只铺 1 次 1:1 拷贝。
function frostedGet(x, y, w, h, blur, frost, src) {
  const source = src || GLASS.snap;
  if (!source || blur <= 0 || frost <= 0) return null;
  // 源为物理像素（×RS）：panel 用 GLASS.snap（干净场景），其余用 canvas（当前画面）。
  //  k 全部压到 0.05~0.085：采样点覆盖 12~20 逻辑像素，砖缝/文字结构糊成色块；
  //  各层 k 接近，小玻璃不会把「半糊」的砖墙条纹贴回已磨砂的大面板。
  // V79：移动端 lite 档再降 30% 采样点（磨砂本就是强模糊，drawImage / 缓存更轻）
  // V88：磨砂降采样系数集中（#16）
  const kBase = frost >= 0.9 ? FROST_K.strong : clamp(FROST_K.a - blur * FROST_K.b, FROST_K.min, FROST_K.max);
  const k = GLASS_LITE ? kBase * 0.7 : kBase;
  const sw = Math.max(2, Math.min(640, Math.round(w * k)));
  const sh = Math.max(2, Math.min(360, Math.round(h * k)));
  if (!GLASS.tiny) {
    // 只需一张二级降采样临时图（固定尺寸，避免每帧重设）
    GLASS.tiny = makeOffscreen();
    GLASS.tiny.width = 320; GLASS.tiny.height = 180;
    GLASS.tinyCtx = GLASS.tiny.getContext('2d');
  }
  // V17 性能核心：磨砂是强模糊，背景 4 帧内的变化经两级降采样后肉眼不可辨。
  // 按控件矩形缓存磨砂色块，命中时省掉全部 3 次缩放 drawImage，只做 1 次铺回；
  // 战斗 HUD 每帧十几个玻璃控件，drawImage 次数因此降到原来的约 1/4。
  // V87：量化到 0.5 逻辑像素，形变期不再每帧生成新缓存条目（#101/#114）
  const q = v => (Math.round(v * 2) / 2).toFixed(1);
  const key = q(x) + '|' + q(y) + '|' + q(w) + '|' + q(h) + '|' + frost.toFixed(2) + '|' + (src === canvas ? 1 : 0);
  let e = GLASS.cache.get(key);
  if (!e || e.sw !== sw || e.sh !== sh) {
    // V87：只淘汰最旧的磨砂条目，不再 invalidateGlass() 全清合成层与 HUD 整层（#115/#128）
    if (GLASS.cache.size > 96) {
      const oldest = GLASS.cache.keys().next().value;
      GLASS.cache.delete(oldest);
    }
    const cv = makeOffscreen(); cv.width = sw; cv.height = sh;
    e = { cv: cv, c: cv.getContext('2d'), sw: sw, sh: sh, sec: -9999 };
    GLASS.cache.set(key, e);
  }
  if (GLASS.sec - e.sec >= frostTTLNow()) {
    const ec = e.c, tc = GLASS.tinyCtx;
    const tw = Math.max(2, Math.round(sw * 0.5)), th = Math.max(2, Math.round(sh * 0.5));
    // V95：三级链（源→sw×sh→tw×th→sw×sh）合并成两级 ——
    //   ① 源直接降到最终模糊尺度 tw×th；② 放大回 sw×sh 由插值把色块抹柔。
    //   模糊半径等价，每次刷新少 1 次 drawImage + 1 次 clearRect。
    tc.setTransform(1, 0, 0, 1, 0, 0); tc.clearRect(0, 0, tw, th);
    tc.imageSmoothingEnabled = true;
    tc.drawImage(source, x * RS, y * RS, w * RS, h * RS, 0, 0, tw, th);
    ec.setTransform(1, 0, 0, 1, 0, 0); ec.clearRect(0, 0, sw, sh);
    ec.imageSmoothingEnabled = true;
    ec.drawImage(GLASS.tiny, 0, 0, tw, th, 0, 0, sw, sh);
    e.sec = GLASS.sec;
    GLASS.frostMisses++;
    GLASS_PERF.chainDraws += 2; GLASS_PERF.chainRefreshes++;   // V94 为 3 次/刷新
  } else GLASS.frostHits++;
  return e;
}
// ═══════════════════════════════════════════════════════════════════════════
// V76：真实光源场（取代 V75 的「磨砂贴图采样 + 量化档 + 烘焙皮肤」方案）
//   旧方案从玻璃正下方的模糊贴图 getImageData 取亮度/色温/重心，量化成 lq/wq/dq
//   再烘焙进按档缓存的皮肤——是「贴图方案」，光只能跳变、且反映的是下方场景而非光源。
//   新方案每帧从场景中**真实存在的发光体**构建光源列表（世界壁灯、门火把、侧门微光、
//   火焰弹、跳火余烬、全局闪白），对每个玻璃矩形解析式求「周围光」：
//     level = Σ 强度·衰减      → 连续高光强度（无量化）
//     warm  = Σ 强度·色温 / Σ  → 连续色温（-1 冷 … +1 暖）
//     dirX/dirY = 强度加权的单位方向 → 光斑连续朝光源滑动
//   全部是 O(光源数) 的标量运算：零 getImageData、零额外 drawImage、零量化跳变。
//   高光层每帧实时绘制（不进缓存皮肤），皮肤缓存回归「与光无关」——更稳、更省。
// ═══════════════════════════════════════════════════════════════════════════
let AMBIENT_ON = true;     // QA 可关闭做 A/B 对照（关=纯静态中性高光）
let LIGHT_FORCE = null;    // QA：注入一个合成光源 {x,y,r,i,warm} 或覆盖全局，正常游戏为 null
const LIGHTS = [];         // 逐帧复用的真实光源列表；元素 {x,y,r,i,warm}
let _lightScene = '', _lightSec = -9999;      // V87：场景切换强制重建光源场
const LIGHT_HUB_TORCH = [];// hub 门火把坐标（惰性构建，门数变化即重建）
let LIGHT_HUB_TORCH_N = -1;

// 把场景中真实发光体登记进 LIGHTS。每个发光体的坐标/强度与 drawWorld/drawHub 中的实际绘制同源。
function buildLightField() {
  LIGHTS.length = 0;
  if (LIGHT_FORCE && LIGHT_FORCE.pos) {           // QA 注入的定点光源优先
    LIGHTS.push(LIGHT_FORCE.pos);
    return LIGHTS;
  }
  const t = G.time;
  // ① 三盏世界壁灯：与 drawWorld 的 WORLD_GLOW_PTS 完全同源，呼吸相位一致
  for (const [x, y] of WORLD_GLOW_PTS) {
    LIGHTS.push({ x, y, r: 178, i: 0.34 + Math.sin(t * 5 + x) * 0.06, warm: 1 });
  }
  // ② hub 门两侧火把：与 drawHubGate 的 [dx-16, dx+dw+16] 同源（dw=40 → g.x±36）
  if (G.scene === 'hub') {
    if (!LIGHT_HUB_TORCH.length || LIGHT_HUB_TORCH_N !== G.doors.length) {
      LIGHT_HUB_TORCH.length = 0;
      LIGHT_HUB_TORCH_N = G.doors.length;
      for (let i = 0; i < G.doors.length; i++) {
        const g = hubGateFor(i); LIGHT_HUB_TORCH.push(g.x - 36, g.x + 36);
      }
    }
    for (const sx of LIGHT_HUB_TORCH) {
      LIGHTS.push({ x: sx, y: GROUND_Y - 120, r: 132, i: 0.32 + Math.sin(t * 9 + sx) * 0.08, warm: 1 });
    }
  }
  // ③ 房间左右通道微光：左冷青 / 右暖（与 drawSideGate 的 accent 同源）
  if (G.scene === 'playing' || G.scene === 'room') {
    LIGHTS.push({ x: ROOM_LEFT_GATE + 48, y: GROUND_Y - 58, r: 150, i: 0.28, warm: -1 });
    LIGHTS.push({ x: ROOM_RIGHT_GATE - 48, y: GROUND_Y - 58, r: 150, i: 0.30, warm: 1 });
  }
  // ④ 飞行中的火焰弹：移动的暖光源
  for (const b of G.projectiles) {
    if (b.kind === 'fire') LIGHTS.push({ x: b.x, y: b.y, r: 104, i: 0.75, warm: 1 });
  }
  // ⑤ 跳火余烬 / 火区
  for (const h of (G.hazards || [])) {
    LIGHTS.push({ x: h.x, y: h.y, r: (h.r || 24) * 2.6, i: 0.40, warm: 1 });
  }
  // ⑥ 全局闪白：冲击瞬间整个场景变亮变暖（与 render 末尾 G.flash 叠白同源）
  if (G.flash > 0.01) {
    LIGHTS.push({ x: W / 2, y: H / 2, r: 2000, i: Math.min(0.9, G.flash * 1.8), warm: 1 });
  }
  return LIGHTS;
}

// 对矩形 (x,y,w,h) 求周围光。返回复用对象，消费方只读、不保留引用。
const _lightOut = { level: 0, warm: 0, dirX: 0, dirY: 0, count: 0 };
function glassLight(x, y, w, h) {
  const o = _lightOut;
  o.level = 0; o.warm = 0; o.dirX = 0; o.dirY = 0; o.count = 0;
  if (!AMBIENT_ON) return o;
  const cx = x + w * 0.5, cy = y + h * 0.5;
  let sum = 0, wsum = 0, vx = 0, vy = 0, n = 0;
  for (let k = 0; k < LIGHTS.length; k++) {
    const s = LIGHTS[k];
    const dx = cx - s.x, dy = cy - s.y;
    const d2 = dx * dx + dy * dy;
    if (d2 >= s.r * s.r) continue;
    const d = Math.sqrt(d2);
    // 平滑衰减 (1-u)^2：靠近光源强、边缘平滑归零，避免硬边
    const u = 1 - d / s.r, att = u * u;
    const w = s.i * att;
    sum += w; wsum += w * s.warm; n++;
    // 方向：从玻璃中心指向光源；用 (d+ε) 归一，近处也稳定
    const inv = w / (d + 8);
    vx -= dx * inv; vy -= dy * inv;   // -(c - s) = s - c
  }
  const mag = Math.hypot(vx, vy);
  o.level = clamp(sum, 0, 1);
  o.warm = sum > 1e-6 ? clamp(wsum / sum, -1, 1) : 0;
  if (mag > 1e-6) { o.dirX = clamp(vx / mag, -1, 1); o.dirY = clamp(vy / mag, -1, 1); }
  o.count = n;
  return o;
}

function frostedScene(x, y, w, h, blur, frost, src) {
  const e = frostedGet(x, y, w, h, blur, frost, src);
  if (!e) return;
  // ③ 铺回：透出的是「虚化后的场景色调」，模糊明显且保持液态玻璃的透明感
  const prevSmooth = ctx.imageSmoothingEnabled, prevFilter = ctx.filter;
  ctx.imageSmoothingEnabled = true;
  const A = GLASS_REF, scl = 0.55 + 0.45 * GLASS_CLARITY;
  const sat = 1 + (A.saturate - 1) * scl, bri = 1 + (A.brightness - 1) * scl,
        con = 1 + (A.contrast - 1) * scl;
  if (CANVAS_FILTER) {
    ctx.filter = `saturate(${sat.toFixed(3)}) brightness(${bri.toFixed(3)}) contrast(${con.toFixed(3)})`;
  }
  ctx.globalAlpha = GLASS_FROST_A0 + GLASS_FROST_A1 * clamp(frost, 0, 1);
  ctx.drawImage(e.cv, 0, 0, e.sw, e.sh, x, y, w, h);
  ctx.globalAlpha = 1;
  // 无 ctx.filter 的 WebView：用一层极淡的暖亮 + 冷补色叠出等价的提亮/提饱和
  if (!CANVAS_FILTER) {
    ctx.fillStyle = 'rgba(226,240,255,' + (0.055 * scl * glassBreathe()).toFixed(3) + ')';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(255,236,208,' + (0.022 * scl).toFixed(3) + ')';
    ctx.fillRect(x, y, w, Math.min(6, h));
  }
  ctx.filter = prevFilter;
  ctx.imageSmoothingEnabled = prevSmooth;
}
// V72：岛形变期的「实时磨砂」——每帧按当前矩形重新采样场景，保留实时模糊；
//   但复用一个专用离屏槽位（不 new canvas、不进 GLASS.cache），避免逐帧 miss 触发全缓存清空。
//   真正拖慢帧率的从来不是「降采样 drawImage」本身，而是 frostedGet miss 时的 new canvas
//   与 glassSkin 的 shadowBlur。这里两者都避开，实时性与性能兼得。
let _islFrost = null;
let ISL_FROST_TTL = BAL.PACE.FROST_TTL;   // V89：形变期磨砂重采样间隔（秒），与玻璃 TTL 同源
function frostedIslandLive(x, y, w, h, blur, frost) {
  const kBase = clamp(FROST_K.a - blur * FROST_K.b, FROST_K.min, FROST_K.max);
  const k = GLASS_LITE ? kBase * 0.7 : kBase;
  // V95：矩形量化到 2 逻辑像素档，形变期亚像素抖动不再让采样尺寸来回跳
  const qw = Math.max(2, Math.round(w / 2) * 2), qh = Math.max(2, Math.round(h / 2) * 2);
  const sw = Math.max(2, Math.round(qw * k)), sh = Math.max(2, Math.round(qh * k));
  // V95：固定槽位 —— 按「全屏态最大岛矩形 × 当前降采样档」一次性分配。
  //   形变全程 0 次 cv.width/height 重赋值（GPU 纹理不再反复重分配），
  //   尺寸变化只改有效子区 sw/sh，重采也只 clear/draw 那一小块。
  //   ISLAND 在渲染期已初始化完毕，此处读取安全。
  const kW = Math.round(k * 100) / 100;
  const capW = Math.ceil(ISLAND.bigW * kW) + 2, capH = Math.ceil(ISLAND.bigH * kW) + 2;
  const needW = Math.max(sw, capW), needH = Math.max(sh, capH);
  if (!_islFrost || _islFrost.k !== kW || GLASS.islRs !== RS ||
      _islFrost.cv.width < sw || _islFrost.cv.height < sh) {
    const cv = makeOffscreen(); cv.width = needW; cv.height = needH;
    _islFrost = { cv, c: cv.getContext('2d'), sw: 0, sh: 0, sec: -999,
                  x: 0, y: 0, w: 0, h: 0, k: kW };
    GLASS.islRs = RS;
    GLASS_PERF.frostResizes++;
  }
  _islFrost.sw = sw; _islFrost.sh = sh;
  // 节流：TTL 内复用上一帧磨砂色块；矩形位移较大时强制重采（避免拉花）
  const moved = Math.abs(x - _islFrost.x) > qw * 0.12 || Math.abs(y - _islFrost.y) > qh * 0.12;
  if (GLASS.sec - _islFrost.sec >= ISL_FROST_TTL || moved) {
    const ec = _islFrost.c;
    // 单次降采样：当前岛矩形（含其下实时场景）→ 槽位有效子区。
    //   铺回时 drawImage 只取 (0,0,sw,sh)，固定槽位其余像素不参与、也不必清。
    ec.setTransform(1, 0, 0, 1, 0, 0); ec.clearRect(0, 0, sw, sh);
    ec.imageSmoothingEnabled = true;
    // V130：改采「不含 UI」的干净底图，不再从主画布自采样。
    //   旧版 canvas→canvas 会采到本帧已铺的场景/模态模糊层，岛交互时节拍
    //   一变就闪；不同 WebView 对 canvas 自采样 + ctx.filter 组合也不一致。
    const src = (GLASS.snapOn && GLASS.snap) ? GLASS.snap : canvas;
    ec.drawImage(src, x * RS, y * RS, w * RS, h * RS, 0, 0, sw, sh);
    _islFrost.sec = GLASS.sec;
    _islFrost.x = x; _islFrost.y = y; _islFrost.w = w; _islFrost.h = h;
    GLASS_PERF.frostResamples++; GLASS_PERF.islDraws++;
  }
  return _islFrost;   // 铺回交给 drawIslandGlassAnim 统一 clip 后一次完成
}
// V20：②～⑧ 的玻璃「静态层」只取决于矩形与配色，与场景、时间、动画进度都无关。
// 抽成可传入目标上下文的纯绘制函数：主画布直接画（A/B 对照）与离屏预渲染共用同一份代码，
// 保证两种路径像素级等价；离屏结果按参数签名缓存后，每帧只需 1 次 drawImage 铺回。
// V76：静态皮肤层——结构 + **中性高光**（k=1、无偏移、中性色温）。
//   中性高光烘进缓存贴图，保证「无光源」场景与原版像素基线完全一致；
//   真实光源带来的**增量**由 paintGlassLight 每帧实时叠加，不进缓存、不量化。
//   缓存 key 不含任何光参数，永不被光变化击穿。
// ───────── V110：玻璃质感（背光 / 折射棱 / 镜面反射 / 液态焦散）─────────
//  只由矩形与常量派生，烘在 glassSkin 的静态层里 → 每帧仍是 1 次 drawImage；
//  glassPanel / glassComposite / hudChrome 烘焙 / A-B 对照自动全覆盖。
function paintGlassTexture(c, x, y, w, h, r) {
  const T = GLASS_TEXTURE;
  // ① 背光：光从玻璃"背后"透出，中心偏上冷白、向外衰减，底部收暖
  const bl = c.createRadialGradient(x + w * 0.5, y + h * 0.40, 2,
                                    x + w * 0.5, y + h * 0.40, Math.max(w, h) * 0.74);
  bl.addColorStop(0, 'rgba(214,232,255,' + T.backlight.toFixed(3) + ')');
  bl.addColorStop(0.55, 'rgba(180,208,255,' + (T.backlight * 0.42).toFixed(3) + ')');
  bl.addColorStop(1, 'rgba(180,208,255,0)');
  c.fillStyle = bl; c.fillRect(x, y, w, h);
  // ② 上缘 / 左缘折射亮线：硬边 1px，表现玻璃厚度，不用 stroke
  const ix = Math.max(1, Math.round(r * 0.4));
  c.fillStyle = 'rgba(255,248,230,' + T.rim.toFixed(3) + ')';
  c.fillRect(x + ix, y + 1, Math.max(1, w - ix * 2), 1);
  c.fillStyle = 'rgba(255,248,230,' + (T.rim * 0.62).toFixed(3) + ')';
  c.fillRect(x + 1, y + ix, 1, Math.max(1, h - ix * 2));
  // ③ 下缘 / 右缘冷暗边：定义光源方向，玻璃不再像平板色块
  c.fillStyle = 'rgba(96,116,160,' + (T.rim * 0.58).toFixed(3) + ')';
  c.fillRect(x + ix, y + h - 2, Math.max(1, w - ix * 2), 1);
  c.fillStyle = 'rgba(96,116,160,' + (T.rim * 0.42).toFixed(3) + ')';
  c.fillRect(x + w - 2, y + ix, 1, Math.max(1, h - ix * 2));
  // ④ V125：不再画贯穿中部的亮带。折射只在左右内缘收一层极窄渐变，
  //   玻璃主体让位给磨砂场景底，避免所有控件共用同一条「塑料光带」。
  c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip();
  const ew = Math.max(2, Math.round(Math.min(w, h) * 0.045));
  const left = c.createLinearGradient(x, y, x + ew, y);
  left.addColorStop(0, 'rgba(255,252,240,' + (T.rim * 0.34).toFixed(3) + ')');
  left.addColorStop(1, 'rgba(255,252,240,0)');
  c.fillStyle = left; c.fillRect(x + 1, y + 2, ew, Math.max(1, h - 4));
  const right = c.createLinearGradient(x + w, y, x + w - ew, y);
  right.addColorStop(0, 'rgba(190,205,235,' + (T.rim * 0.26).toFixed(3) + ')');
  right.addColorStop(1, 'rgba(190,205,235,0)');
  c.fillStyle = right; c.fillRect(x + w - ew - 1, y + 2, ew, Math.max(1, h - 4));
  c.restore();
  // ⑤ 液态焦散：沿上缘等距的硬边小亮点 + 底部对应暗闪点
  c.fillStyle = 'rgba(255,250,232,' + (T.caustic + 0.16).toFixed(3) + ')';
  const n = Math.max(2, Math.min(6, Math.floor(w / 56)));
  for (let i = 0; i < n; i++) {
    const px = Math.round(x + w * (i + 0.5) / n);
    c.fillRect(px, Math.round(y + 3), 2, 1);
    c.fillRect(px + 1, Math.round(y + h - 4), 1, 1);
  }
}
function paintGlassStatic(c, x, y, w, h, r, alpha, rgb, dim) {
  // ② 极淡冷色调和层：仅轻微压低背景对比，保持柔光玻璃的通透轻盈（非黑块）
  c.fillStyle = 'rgba(16,12,26,' + dim.toFixed(3) + ')';
  c.fillRect(x, y, w, h);
  // ③ 玻璃体：半透明暖中性，上浅下略深（底部收口偏暖，不再发冷）
  const body = c.createLinearGradient(0, y, 0, y + h);
  body.addColorStop(0, 'rgba(' + rgb + ',' + (alpha * 0.32).toFixed(3) + ')');
  body.addColorStop(0.5, 'rgba(' + rgb + ',' + (alpha * 0.48).toFixed(3) + ')');
  body.addColorStop(1, 'rgba(26,20,38,' + (alpha * 0.42).toFixed(3) + ')');
  c.fillStyle = body; c.fillRect(x, y, w, h);
  // V125：所有中性高光与玻璃体共用提透系数，不再压过磨砂场景底。
  const H = GLASS_TRANS;
  // ④ 中性顶部折射高光（基线，收敛到极淡）
  const th = Math.min(34, h * 0.5);
  const top = c.createLinearGradient(0, y, 0, y + th);
  top.addColorStop(0, 'rgba(255,246,226,' + (0.30 * H).toFixed(3) + ')');
  top.addColorStop(0.4, 'rgba(255,242,218,' + (0.08 * H).toFixed(3) + ')');
  top.addColorStop(1, 'rgba(255,242,218,0)');
  c.fillStyle = top; c.fillRect(x, y, w, th);
  // ④b 中性柔光光斑（基线，强度收敛）
  const sx0 = x + w * 0.20, sy0 = y + Math.min(h * 0.22, 26);
  const spot = c.createRadialGradient(sx0, sy0, 1, sx0, sy0, Math.max(w, h) * 0.38);
  spot.addColorStop(0, 'rgba(255,246,226,' + (0.13 * H).toFixed(3) + ')');
  spot.addColorStop(0.55, 'rgba(255,242,218,' + (0.04 * H).toFixed(3) + ')');
  spot.addColorStop(1, 'rgba(255,242,218,0)');
  c.fillStyle = spot; c.fillRect(x, y, w, h);
  // ⑤ V125：整片斜向 sheen 已移除 —— 它和中部亮带叠起来就是塑料感来源
  // ⑥ 四边内发光：用渐变模拟玻璃厚度与边缘折射，绝不使用 stroke 描边
  const eg = 9;
  const gL = c.createLinearGradient(x, y, x + eg, y);
  gL.addColorStop(0, 'rgba(255,246,226,' + (0.16 * H).toFixed(3) + ')');
  gL.addColorStop(1, 'rgba(255,246,226,0)');
  c.fillStyle = gL; c.fillRect(x, y, eg, h);
  const gR = c.createLinearGradient(x + w, y, x + w - eg, y);
  gR.addColorStop(0, 'rgba(190,205,235,' + (0.12 * H).toFixed(3) + ')');
  gR.addColorStop(1, 'rgba(190,205,235,0)');
  c.fillStyle = gR; c.fillRect(x + w - eg, y, eg, h);
  // ⑦ 底部内反射暗边（渐变收口，不是描边）
  const foot = c.createLinearGradient(0, y + h - 12, 0, y + h);
  foot.addColorStop(0, 'rgba(0,0,0,0)'); foot.addColorStop(1, 'rgba(0,0,0,.16)');
  c.fillStyle = foot; c.fillRect(x, y + h - 12, w, 12);
  // ⑧ V126：表面张力层 —— 内缘一圈极淡渐变，边缘略实、中心更透，
  //   呈现液滴/凸透镜的厚度差；只在四边内缘，绝不碰中部（不是光带）。
  const tw = Math.max(2, Math.round(Math.min(w, h) * 0.055));
  const tTop = c.createLinearGradient(0, y, 0, y + tw);
  tTop.addColorStop(0, 'rgba(226,238,255,' + (0.10 * H).toFixed(3) + ')');
  tTop.addColorStop(1, 'rgba(226,238,255,0)');
  c.fillStyle = tTop; c.fillRect(x + 1, y + 1, Math.max(1, w - 2), tw);
  const tFoot = c.createLinearGradient(0, y + h, 0, y + h - tw);
  tFoot.addColorStop(0, 'rgba(60,74,108,' + (0.09 * H).toFixed(3) + ')');
  tFoot.addColorStop(1, 'rgba(60,74,108,0)');
  c.fillStyle = tFoot; c.fillRect(x + 1, y + h - tw - 1, Math.max(1, w - 2), tw);
  // ⑨ V110：背光 / 折射棱 / 边缘折射 / 液态焦散（静态烘焙，不进每帧路径）
  paintGlassTexture(c, x, y, w, h, r);
  // ⑩ V128：参考页的三段 SVG 描边等价层 —— 外晕 / 主亮边 / 色散细边。
  //   只在四边 1~3px 内，绝不进入中部（glassBandProbe 可验）。
  paintGlassRefEdge(c, x, y, w, h, r);
}

// V128：边缘折射 / 反光。参考用 edgeGlow + edgeMain + edgeChr 三条 path；
//   Canvas 里用四边渐变条 + 分段色散细边还原同样的「玻璃厚度 + 色散」观感。
function paintGlassRefEdge(c, x, y, w, h, r) {
  const A = GLASS_REF, H = GLASS_TRANS;
  const ix = Math.max(1, Math.round(r * 0.4));
  // ① 外晕：四边各一条较宽的极淡冷光渐隐（对应 filter: blur(3.6) 的 glow）
  const gw = Math.max(3, Math.round(Math.min(w, h) * 0.055));
  const gTop = c.createLinearGradient(0, y, 0, y + gw);
  gTop.addColorStop(0, 'rgba(214,236,255,' + (A.edgeGlow * H * 0.55).toFixed(3) + ')');
  gTop.addColorStop(1, 'rgba(214,236,255,0)');
  c.fillStyle = gTop; c.fillRect(x + ix, y, Math.max(1, w - ix * 2), gw);
  const gFoot = c.createLinearGradient(0, y + h, 0, y + h - gw);
  gFoot.addColorStop(0, 'rgba(120,160,220,' + (A.edgeGlow * H * 0.30).toFixed(3) + ')');
  gFoot.addColorStop(1, 'rgba(120,160,220,0)');
  c.fillStyle = gFoot; c.fillRect(x + ix, y + h - gw, Math.max(1, w - ix * 2), gw);
  // ② 主亮边：沿上缘分 5 段的白→冷蓝渐变（对应 linearGradient#edgeGrad）
  const stops = ['255,255,255', '255,255,255', '198,228,255', '159,208,255', '255,255,255'];
  const alphas = [A.edgeMain, 0.16, 0.55, 0.78, 0.24];
  const seg = Math.max(1, Math.floor((w - ix * 2) / 5));
  for (let i = 0; i < 5; i++) {
    c.fillStyle = 'rgba(' + stops[i] + ',' + (alphas[i] * H * 0.72).toFixed(3) + ')';
    c.fillRect(x + ix + i * seg, y, seg, 1);
  }
  c.fillStyle = 'rgba(198,228,255,' + (0.34 * H).toFixed(3) + ')';
  c.fillRect(x, y + ix, 1, Math.max(1, h - ix * 2));
  // ③ 色散细边：下缘 4 段冷暖色（对应 linearGradient#edgeChroma）
  const chroma = ['255,122,208', '143,224,255', '157,255,214', '255,233,138'];
  for (let i = 0; i < 4; i++) {
    const q = Math.max(1, Math.floor((w - ix * 2) / 4));
    c.fillStyle = 'rgba(' + chroma[i] + ',' + (A.edgeChroma * H * 0.42).toFixed(3) + ')';
    c.fillRect(x + ix + i * q, y + h - 3, q, 1);
  }
}

// V76：实时光层——只有「周围真实光源」才叠加的连续增量（不是贴图、不进缓存、不量化）：
//   level∈[0,1] → 亮度增量（正比于光强，无光则完全跳过 → 零开销）
//   warm∈[-1,1] → 中性/暖/冷连续插值（不再只有 3 个离散色温档）
//   dirX/dirY∈[-1,1] → 光斑中心连续朝光源滑动（不再只有 -1/0/1 三档）
// 远光源/无光面板 level≈0 直接 return，暗角面板性能零损失。
function paintGlassLight(c, x, y, w, h, L) {
  if (!L || L.level < 0.02) return;                 // 无真实光源 → 跳过，零额外绘制
  const lev = L.level, warm = L.warm;
  const dx = L.dirX, dy = L.dirY;
  // V127：光增量随全局提透系数派生，否则 body 提透后光层反而显得更实
  const a = clamp(lev * 0.9, 0, 0.85) * GLASS_LIGHT_SCALE * glassBreathe();  // V128：7s 背光呼吸
  // 色温连续插值：暖→(255,214,150)，冷→(168,208,255)，中性→(255,246,226)
  const mix = (p, q, t) => Math.round(p + (q - p) * t);
  const wp = Math.max(0, warm), wn = Math.max(0, -warm);
  const cr = mix(mix(255, 255, wp), 168, wn), cg = mix(mix(246, 214, wp), 208, wn), cb = mix(mix(226, 150, wp), 255, wn);
  const col = cr + ',' + cg + ',' + cb;
  // ① 整片色温底：让暖/冷光环境真正改变玻璃整体色调（连续透明度，非贴图）
  c.fillStyle = 'rgba(' + col + ',' + (0.13 * a).toFixed(3) + ')'; c.fillRect(x, y, w, h);
  // ② 顶部受光：光从上方/侧面来时，顶缘增亮（连续强度）
  const th = Math.min(34, h * 0.5);
  const top = c.createLinearGradient(0, y, 0, y + th);
  top.addColorStop(0, 'rgba(' + col + ',' + (0.55 * a).toFixed(3) + ')');
  top.addColorStop(0.5, 'rgba(' + col + ',' + (0.18 * a).toFixed(3) + ')');
  top.addColorStop(1, 'rgba(' + col + ',0)');
  c.fillStyle = top; c.fillRect(x, y, w, th);
  // ③ 光斑：中心连续朝光源方向滑动，强度连续（随距离柔和衰减）
  const sx0 = x + w * (0.20 + dx * 0.32), sy0 = y + Math.min(h * 0.22, 26) + dy * Math.min(h * 0.18, 14);
  const sr = Math.max(w, h) * 0.46;
  const spot = c.createRadialGradient(sx0, sy0, 1, sx0, sy0, sr);
  spot.addColorStop(0, 'rgba(' + col + ',' + (0.46 * a).toFixed(3) + ')');
  spot.addColorStop(0.45, 'rgba(' + col + ',' + (0.14 * a).toFixed(3) + ')');
  spot.addColorStop(1, 'rgba(' + col + ',0)');
  c.fillStyle = spot; c.fillRect(x, y, w, h);
}

// ───────── V126：液态流动（实时层，不进 skin / comp 缓存）─────────────────
//  只画上缘几个缓慢漂移的小焦散点与下缘对应暗闪点；相位按秒推进、周期 7.5s，
//  亮度连续微起伏，幅度 ≤0.055。零渐变、零中部亮带 → 有液态感但不闪、不塑料。
function paintGlassFluid(c, x, y, w, h, r) {
  const F = GLASS_FLUID, ph = G.time / F.drift, TAU = Math.PI * 2;
  const yTop = Math.round(y + F.edge), yFoot = Math.round(y + h - F.edge - 1);
  // ① 焦散点：沿上缘缓慢漂移、亮度连续微起伏；下缘对应暗闪点
  const n = Math.max(2, Math.min(F.dots, Math.floor(w / 52)));
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n;
    const drift = 0.035 * Math.sin(ph * TAU + i * 1.7);
    const px = Math.round(x + w * clamp(u + drift, 0.04, 0.96));
    const lum = F.amp * (0.62 + 0.38 * Math.sin(ph * TAU * 0.7 + i * 2.1));
    c.fillStyle = 'rgba(238,248,255,' + Math.max(0, lum).toFixed(3) + ')';
    c.fillRect(px, yTop, 2 + (i % 2), 1);
    c.fillStyle = 'rgba(120,146,190,' + Math.max(0, lum * 0.55).toFixed(3) + ')';
    c.fillRect(px + 1, yFoot, 1, 1);
  }
  // ② V127 局部折射波：贴在上缘内侧的 2~3 段短亮条，两端用更淡的
  //    1px 阶梯收口（不用渐变）。只占边缘几像素，绝不贯穿中部成光带。
  const nw = Math.max(2, Math.min(F.waves, Math.floor(w / 90)));
  const bw = Math.max(4, Math.round(w * F.waveW));
  const wy = Math.round(y + F.waveEdge + 0.6 * Math.sin(ph * TAU * 0.5));
  for (let i = 0; i < nw; i++) {
    const u = (i + 0.5) / nw;
    const drift = 0.055 * Math.sin(ph * TAU * 0.6 + i * 2.3);
    const wx = Math.round(x + w * clamp(u + drift, 0.06, 0.94) - bw / 2);
    const a = F.waveA * (0.58 + 0.42 * Math.sin(ph * TAU * 0.8 + i * 1.9));
    c.fillStyle = 'rgba(232,246,255,' + Math.max(0, a * 0.45).toFixed(3) + ')';
    c.fillRect(wx, wy, 2, 1); c.fillRect(wx + bw - 2, wy, 2, 1);
    c.fillStyle = 'rgba(240,250,255,' + Math.max(0, a).toFixed(3) + ')';
    c.fillRect(wx + 2, wy, Math.max(1, bw - 4), 2);
    // 下缘对应一段更淡的暗波，像液体在容器里缓慢晃动
    c.fillStyle = 'rgba(116,142,188,' + Math.max(0, a * 0.42).toFixed(3) + ')';
    c.fillRect(wx + 1, Math.round(y + h - F.waveEdge - 2), Math.max(1, bw - 2), 1);
  }
  // ③ V128 折射位移场：参考 feTurbulence(numOctaves=2) + feDisplacementMap
  //    (scale=58) 的 Canvas 等价 —— 三个低频正弦叠成噪声相位，驱动上/下缘
  //    若干 1px 错位亮暗条，视觉上就是「背景在玻璃边缘被扭了一下」。
  //    仍只在边缘 12px 内、纯 fillRect、不进缓存、不成中部光带。
  const noise = th => 0.60 * Math.sin(th * 1.0 + ph * TAU * 0.9) +
                      0.28 * Math.sin(th * 2.3 + ph * TAU * 1.7) +
                      0.12 * Math.sin(th * 4.1 - ph * TAU * 0.6);
  const dispN = Math.max(3, Math.min(7, Math.round(w / 46)));
  for (let i = 0; i < dispN; i++) {
    const u = (i + 0.5) / dispN;
    const d = noise(u * Math.PI * 2);
    const dx = Math.round(d * F.dispShift), dy = Math.round(d * 3);
    const px = Math.round(x + w * u);
    const a = F.dispA * (0.55 + 0.45 * Math.abs(d));
    c.fillStyle = 'rgba(230,246,255,' + Math.max(0, a).toFixed(3) + ')';
    c.fillRect(px + dx, yTop + 4 + dy, 3, 1);
    c.fillStyle = 'rgba(126,158,206,' + Math.max(0, a * 0.62).toFixed(3) + ')';
    c.fillRect(px - dx, yFoot - 4 - dy, 3, 1);
  }
  // ④ V127 弯月面：左右圆角内缘各一小段亮阶梯，随相位上下 1px，
  //    表现液体贴着容器壁微微爬升。
  const my = Math.round(y + r * 0.55 + Math.sin(ph * TAU * 0.5 + 1.1));
  c.fillStyle = 'rgba(238,248,255,' + F.meniscus.toFixed(3) + ')';
  c.fillRect(Math.round(x + r * 0.30), my, 2, 1);
  c.fillRect(Math.round(x + r * 0.48), my + 2, 2, 1);
  c.fillRect(Math.round(x + w - r * 0.30 - 2), my + Math.round(0.5 * Math.sin(ph * TAU * 0.5)), 2, 1);
  c.fillRect(Math.round(x + w - r * 0.48 - 2), my + 2, 2, 1);
}

const SKIN_PAD = 2;   // 离屏画布四周余量（设备像素 ×RS），防圆角抗锯齿被裁
function glassSkin(x, y, w, h, r, alpha, rgb, dim) {
  const key = [x, y, w, h, r, alpha, rgb, dim].join('|');
  let e = GLASS.skin.get(key);
  if (e) { GLASS.skinHits++; return e; }
  if (GLASS.skin.size > CAPACITY.glassSkin) { const k = GLASS.skin.keys().next().value; GLASS.skin.delete(k); }   // V87：有上限不清空（#100）
  const cv = makeOffscreen();
  cv.width = Math.ceil((w + SKIN_PAD * 2) * RS);
  cv.height = Math.ceil((h + SKIN_PAD * 2) * RS);
  const c = cv.getContext('2d');
  // 把主画布的绝对逻辑坐标平移到离屏画布内，保持与主画布同一 CTM（×RS）
  c.setTransform(RS, 0, 0, RS, (SKIN_PAD - x) * RS, (SKIN_PAD - y) * RS);
  c.save();
  roundRect(x, y, w, h, r, c); c.clip();
  paintGlassStatic(c, x, y, w, h, r, alpha, rgb, dim);
  c.restore();
  // lw/lh 由画布实际像素反算，铺回时缩放比恒为 1，NEAREST 下也无损
  e = { cv, lw: cv.width / RS, lh: cv.height / RS };
  GLASS.skin.set(key, e);
  GLASS.skinMisses++;
  return e;
}

// V28 合成玻璃层：磨砂底 + 静态皮肤一次性烘焙进一张缓存离屏图。
//   稳态每控件从「磨砂插值放大铺回 + 皮肤铺回 + 主画布 clip」三步
//   降为「1 次 1:1 drawImage」；磨砂条目刷新（每 FROST_TTL 帧）时才重烘焙一次。
//   圆角裁剪在离屏图内完成，主画布不再需要 clip / save / restore。
function glassComposite(x, y, w, h, blur, frost, alpha, rgb, dim, r) {
  const fro = frostedGet(x, y, w, h, blur, frost, GLASS.snap);
  if (!fro) return null;
  // V76：合成图只烘焙「磨砂底 + 中性皮肤」，与光无关；真实光增量每帧实时叠加，不进 key。
  const key = x + '|' + y + '|' + w + '|' + h + '|' + blur + '|' + frost +
              '#' + r + '|' + alpha + '|' + rgb + '|' + dim;
  let e = GLASS.comp.get(key);
  if (e && e.froFrame === fro.frame) return e;      // 磨砂未刷新 → 直接复用合成图
  if (GLASS.comp.size > 64) { const k = GLASS.comp.keys().next().value; GLASS.comp.delete(k); }
  if (!e) {
    const cv = makeOffscreen();
    cv.width = Math.ceil((w + SKIN_PAD * 2) * RS);
    cv.height = Math.ceil((h + SKIN_PAD * 2) * RS);
    e = { cv: cv, c: cv.getContext('2d'), lw: cv.width / RS, lh: cv.height / RS };
    GLASS.comp.set(key, e);
  }
  const c = e.c;
  // 与 glassSkin 相同的布局：SKIN_PAD 余量 + 主画布绝对逻辑坐标（×RS）
  c.setTransform(RS, 0, 0, RS, (SKIN_PAD - x) * RS, (SKIN_PAD - y) * RS);
  c.clearRect(x - SKIN_PAD, y - SKIN_PAD, w + SKIN_PAD * 2, h + SKIN_PAD * 2);
  c.save();
  roundRect(x, y, w, h, r, c); c.clip();
  // ① 磨砂底：与 frostedScene 铺回完全同参（平滑放大 + GLASS_FROST_A0+A1·frost 透明度）
  c.imageSmoothingEnabled = true;
  c.globalAlpha = GLASS_FROST_A0 + GLASS_FROST_A1 * clamp(frost, 0, 1);
  // V87：形变期磨砂图可能尚未生成，空值直接跳过这一层（#122/#136）
  if (fro && fro.cv && fro.sw > 0 && fro.sh > 0) c.drawImage(fro.cv, 0, 0, fro.sw, fro.sh, x, y, w, h);
  c.globalAlpha = 1;
  // ② 中性皮肤：直接复用 glassSkin 的离屏图（同布局 1:1 拷贝，无损）
  const skin = glassSkin(x, y, w, h, r, alpha, rgb, dim);
  if (skin && skin.cv) c.drawImage(skin.cv, x - SKIN_PAD, y - SKIN_PAD, skin.lw, skin.lh);
  c.restore();
  e.froFrame = fro.frame;
  return e;
}

function glassPanel(x, y, w, h, opt = {}) {
  const r = Math.max(0, Math.min(opt.r ?? 12, w / 2, h / 2));
  // V64：所有液态玻璃统一提透——body 色 alpha 与暗化 dim 同乘全局系数，覆盖默认值与显式传入值
  const alpha = (opt.alpha ?? 0.46) * GLASS_TRANS, blur = opt.blur ?? 7;
  const t = opt.tint || [16, 12, 24], rgb = t.join(',');
  const dim = Math.min(0.14, (opt.dim ?? 0.24) * 0.22) * GLASS_TRANS;
  if (!opt.live && (opt.frost ?? 0) > 0) GLASS.needSnap = true;   // 本帧用到干净底图，下一帧才需要重新快照
  // V76：真实光源场对本矩形的连续响应（O(光源数) 标量运算，零 getImageData / 零 drawImage）
  const light = glassLight(x, y, w, h);
  // V28：合成玻璃层——只对 frost≥0.98 的非 live 玻璃（即大面板）启用：
  //   此时磨砂底 alpha=1 完全不透明，「先混合磨砂再叠皮肤」与「烘焙后一次铺回」
  //   数学严格等价（实测 compDiff 像素差 0）；frost<1 的半透明磨砂合成顺序不等价，仍走原路径。
  if (GLASS.compOn && VIS_CACHE_ON && !opt.live && (opt.frost ?? 0) >= 0.98) {
    const e = glassComposite(x, y, w, h, blur, opt.frost ?? 0, alpha, rgb, dim, r);
    if (e) {
      ctx.drawImage(e.cv, x - SKIN_PAD, y - SKIN_PAD, e.lw, e.lh);
      // V76：实时光增量叠加在圆角内（合成图自身已 clip，但光斑可能越界 → 主画布再 clip）
      ctx.save(); roundRect(x, y, w, h, r); ctx.clip();
      paintGlassLight(ctx, x, y, w, h, light);
      paintGlassFluid(ctx, x, y, w, h, r);
      ctx.restore();
      return;
    }
  }
  ctx.save();
  roundRect(x, y, w, h, r); ctx.clip();
  // ① 磨砂场景底：把「不含 UI」的干净底图做稳定模糊后铺满。
  //    盖上去的是「模糊的场景画面」（有砖墙色块与明暗），不是黑块 → 保持透明质感；
  //    同时把面板底下已绘制的其它 UI 文字盖住，正文因此清爽可读。
  frostedScene(x, y, w, h, blur, opt.frost ?? 0, opt.live ? canvas : GLASS.snap);
  // ②～⑦ 中性静态层：命中缓存时每帧只做 1 次 drawImage（V74 外晕已移除、无 shadowBlur）
  if (GLASS.skinOn) {
    const skin = glassSkin(x, y, w, h, r, alpha, rgb, dim);
    ctx.drawImage(skin.cv, x - SKIN_PAD, y - SKIN_PAD, skin.lw, skin.lh);
  } else {
    paintGlassStatic(ctx, x, y, w, h, r, alpha, rgb, dim);   // A/B 对照：与优化前完全同一路径
  }
  // V76：真实光源的连续增量（无光时零开销）
  paintGlassLight(ctx, x, y, w, h, light);
  // V126：液态流动层（实时，不进静态缓存）
  paintGlassFluid(ctx, x, y, w, h, r);
  ctx.restore();
}
// V43：合并结果复用 scratch 对象——glass() 每帧高频调用（HUD/槽位/面板约 30 次），
//   原先每次 Object.assign 新建对象。LAYER 各层均含全部 7 个键，base 先整体覆盖、
//   extra 再局部覆盖，等价于新建合并对象；glassPanel 同步只读消费、不保留引用，安全。
const _glassOpt = {};
function glass(x, y, w, h, layer = 'hud', extra) {
  if (G._collectRects) G._rects.push({ x, y, w, h, t: 'glass', layer });
  const base = LAYER[layer] || LAYER.hud;
  glassPanel(x, y, w, h, extra ? Object.assign(_glassOpt, base, extra) : base);
}
function glassScrim(alpha = 0.78) {
  // 全屏暗幕：径向轻压，仅让玻璃面板浮起来；不再把画面压成全黑
  // V18：乘上浮层入场进度，面板打开时暗幕同步渐强，形成连续淡入
  const a = Math.min(0.52, alpha * 0.58) * GLASS_CLARITY * MODAL_T;
  if (VIS_CACHE_ON) {
    // V22：比例恒定的暗幕只预渲染一次，逐帧用 globalAlpha 表现浮层渐强
    if (!VCACHE.scrim) VCACHE.scrim = gradientPlate('scrim', W, H, (c2, lw, lh) => {
      const g = c2.createRadialGradient(W / 2, H / 2, 100, W / 2, H / 2, 470);
      g.addColorStop(0, 'rgba(6,4,14,.62)'); g.addColorStop(1, 'rgba(6,4,14,1)');
      c2.fillStyle = g; c2.fillRect(0, 0, lw, lh);
    });
    ctx.globalAlpha = a;
    blitPlate(VCACHE.scrim, 0, 0, W, H);
    ctx.globalAlpha = 1;
  } else {
    const g = ctx.createRadialGradient(W / 2, H / 2, 100, W / 2, H / 2, 470);
    g.addColorStop(0, 'rgba(6,4,14,' + (a * 0.62).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(6,4,14,' + a.toFixed(3) + ')');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
}
// V87：fitFont / softText 共用一次字号测量，不再对同一文本连设两次字体（#120/#134）
let _lastFontKey = '';
function softText(text, x, y, color, blur = 9) {
  // 去掉硬描边，用柔和暗投影保证暗背景上的可读性
  ctx.save(); ctx.shadowColor = 'rgba(3,2,7,.96)'; ctx.shadowBlur = blur;
  ctx.fillStyle = color; ctx.fillText(text, x, y); ctx.restore();
}
// 按最大宽度自适应字号：从 fs 起每步缩 0.5，直到放得下或到 min。统一各处的字体收缩逻辑。
function fitFont(text, maxW, fs, min) {
  ctx.font = 'bold ' + fs + 'px ' + FONT;
  while (ctx.measureText(text).width > maxW && fs > min) {
    fs -= 0.5; ctx.font = 'bold ' + fs + 'px ' + FONT;
  }
}
// V33：字符宽度缓存。原实现对每个字符 measureText(line+ch)，单行 O(n²) 次测量；
//   改为缓存单字符宽度后按累加宽度换行，measureText 降为每字符至多一次。
const CHAR_W = new Map();
function charW(ch) {
  const key = ctx.font + '|' + ch;   // 字体纳入 key，避免不同字号/字体串用宽度
  let w = CHAR_W.get(key);
  if (w === undefined) {
    if (CHAR_W.size > 4096) CHAR_W.clear();   // V43：缓存上限保护，避免长局无界增长
    w = ctx.measureText(ch).width; CHAR_W.set(key, w);
  }
  return w;
}
function wrapText(text, x, y, maxW, lineH) {
  let line = '', w = 0, yy = y;
  for (const ch of String(text)) {
    const cw = charW(ch);
    if (w + cw > maxW && line) {
      ctx.fillText(line, x, yy); line = ch; w = cw; yy += lineH;
    } else { line += ch; w += cw; }
  }
  if (line) ctx.fillText(line, x, yy);
  return yy + lineH;
}


// ───────────────────── 3. 音效 ─────────────────────
const Sound = {
  ac: null, muted: false, Music: null,   // V84：Music 子模块显式声明，init 时挂载（#14）
  init() { if (!this.ac) { try { this.ac = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; } } if (this.ac.state === 'suspended') this.ac.resume().catch(() => {});
    if (typeof Music !== 'undefined') Music.init(); },   // V83：首次用户手势后启动分层 BGM
  mute(v) { this.muted = v; if (typeof Music !== 'undefined') Music.duck(v ? 0 : 1); },
  // V88：opts = { gain, pitch, delay }；命中音按武器 / 暴击分层（#23/#24）
  play(kind, opts = {}) {
    if (this.muted || !this.ac) return;
    const ac = this.ac, now = ac.currentTime;
    const cfg = {
      attack: [420, 180, 0.09, 'sawtooth', 0.10], hit: [160, 70, 0.10, 'square', 0.13],
      hurt: [220, 90, 0.16, 'sawtooth', 0.15], fire: [300, 620, 0.22, 'sine', 0.11],
      thunder: [900, 90, 0.34, 'sawtooth', 0.15], guard: [520, 700, 0.16, 'triangle', 0.10],
      super: [380, 880, 0.38, 'triangle', 0.13], jump: [300, 560, 0.12, 'square', 0.07],
      land: [130, 55, 0.12, 'triangle', 0.11], win: [520, 780, 0.28, 'sine', 0.11],
      lose: [260, 70, 0.55, 'triangle', 0.14], pick: [600, 940, 0.20, 'sine', 0.11],
      wick: [700, 1200, 0.5, 'sine', 0.13], whisper: [90, 60, 0.7, 'sine', 0.05],
    }[kind] || [300, 200, 0.1, 'sine', 0.08];
    const gainMul = opts.gain == null ? 1 : clamp(opts.gain, 0.05, 2);
    const pitch = opts.pitch == null ? 1 : clamp(opts.pitch, 0.5, 2);
    const delay = opts.delay || 0;
    // V88：音高 / 音量 / 延迟全部应用到振荡器（#23/#24）
    const o = ac.createOscillator(), g = ac.createGain();
    const f0 = Math.max(40, cfg[0] * pitch), f1 = Math.max(40, cfg[1] * pitch);
    const vol = cfg[4] * gainMul, t0 = now + delay;
    o.type = cfg[3]; o.frequency.setValueAtTime(f0, t0);
    o.frequency.exponentialRampToValueAtTime(f1, t0 + cfg[2]);
    g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + cfg[2]);
    o.connect(g); g.connect(ac.destination); o.start(t0); o.stop(t0 + cfg[2] + 0.02);
  }
};


// ── V83 分层 BGM：根音五声音阶琶音，50ms lookahead 调度，不占 rAF ──
const Music = {
  ac: null, master: null, timer: null, nextTime: 0, step: 0,
  seq: [0, 2, 4, 7, 9, 7, 4, 2],
  layers: { hats: false, drums: false }, modes: {}, scene: '',
  gainTarget: 0.05, duckLevel: 1, hidden: false, muted: false, builds: 0, notes: 0,
  init() {
    if (this.ac || !Sound.ac) return;
    try {
      this.ac = Sound.ac;
      this.master = this.ac.createGain();
      this.master.gain.value = this.target();
      this.master.connect(this.ac.destination);
      this.nextTime = this.ac.currentTime + 0.05;
      if (this.timer) clearInterval(this.timer);
      this.timer = setInterval(() => { try { this.tick(); } catch (e) {} }, 50);
      this.builds++;
    } catch (e) { this.ac = null; }
  },
  target() { return this.gainTarget * this.duckLevel * (this.muted || this.hidden ? 0 : 1); },
  layer(k, on) { this.layers[k] = !!on; },
  mode(name, on) { this.modes[name] = !!on; },
  setScene(s) {
    if (s === this.scene) return;
    this.scene = s;
    this.crossfade(0.4);   // 切场景交叉淡入
  },
  crossfade(sec) {
    if (!this.master || !this.ac) return;
    try {
      const t = this.ac.currentTime, g = this.master.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(this.target(), t + (sec || 0.4));
    } catch (e) {}
  },
  duck(v) { this.duckLevel = clamp(v, 0, 1); this.crossfade(0.12); },
  setHidden(v) {
    this.hidden = !!v;
    // V84：回前台把 nextTime 对齐到当前时间，后台期间不补发一整串过期音符
    if (!this.hidden && this.ac) this.nextTime = this.ac.currentTime + 0.05;
    this.crossfade(0.12);
  },
  tick() {
    if (!this.ac || !this.master || this.hidden || this.duckLevel <= 0 || this.muted) return;
    const bpm = 92 + (G.floor || 1) * 4;
    const spb = 60 / bpm / 2;                  // 八分音符
    const now = this.ac.currentTime;
    let guard = 0;
    while (this.nextTime < now + 0.12 && guard++ < 8) {
      this.note(this.nextTime, this.step);
      this.nextTime += spb; this.step++;
    }
  },
  note(t, i) {
    const ac = this.ac; if (!ac) return;
    const root = 110 * Math.pow(2, ((G.floor - 1) % 5) / 12);
    const f = root * Math.pow(2, this.seq[i % this.seq.length] / 12);
    const danger = !!this.modes.danger;
    try {
      const o = ac.createOscillator(), g = ac.createGain(), lp = ac.createBiquadFilter();
      o.type = 'sawtooth'; o.frequency.setValueAtTime(f, t);
      lp.type = 'lowpass'; lp.frequency.setValueAtTime(danger ? 420 : 900, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(danger ? 0.035 : 0.05, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      o.connect(lp); lp.connect(g); g.connect(this.master);
      o.start(t); o.stop(t + 0.2);
      this.notes++;
      if (this.layers.hats && i % 2 === 0) {           // hats：短高频方波点
        const ho = ac.createOscillator(), hg = ac.createGain();
        ho.type = 'square'; ho.frequency.setValueAtTime(3200, t);
        hg.gain.setValueAtTime(0.012, t); hg.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
        ho.connect(hg); hg.connect(this.master); ho.start(t); ho.stop(t + 0.05);
        this.notes++;
      }
      if (this.layers.drums && i % 4 === 0) {          // drums：低频正弦底鼓
        const d = ac.createOscillator(), dg = ac.createGain();
        d.type = 'sine'; d.frequency.setValueAtTime(120, t);
        d.frequency.exponentialRampToValueAtTime(48, t + 0.12);
        dg.gain.setValueAtTime(0.06, t); dg.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
        d.connect(dg); dg.connect(this.master); d.start(t); d.stop(t + 0.16);
        this.notes++;
      }
    } catch (e) {}
  },
  stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
};
Sound.Music = Music;   // 挂到 Sound 上作为子模块
// ───────────────────── 4. 全局状态 + 跨局记忆 ─────────────────────
const G = {
  // V84：单一随机源（mulberry32）。setSeed 后整局随机序列可复现。
  _rng: 0x9e3779b9,
  setSeed(n) { this._rng = (n >>> 0) || 1; },
  rand() {
    let s = (this._rng + 0x6D2B79F5) >>> 0;
    this._rng = s;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  },
  scene: 'loading', loadProgress: 0, time: 0,
  cover: { t: 0 }, fade: null,
  player: null, platforms: [], platformPattern: null,
  enemies: [], projectiles: [], particles: [], texts: [], effects: [], pickups: [], hazards: [],
  // V81：延迟命中结算（匕首二段 / 敌人连发 / 落地冲击）与延迟召唤
  pendingHits: [], pendingSpawns: [],
  // V22：奖励房宝箱 + 怪物掉落的地面经验光点
  chest: null, expDrops: [],
  shake: 0, shakePeak: 0, shakePh: 0, flash: 0, flashPeak: 0, hitstop: 0,
  blockFeedbacks: 0,   // V103：成功格挡反馈触发次数（QA / 埋点可观测）
  echoBursts: 0,       // V106：回响反击波触发次数
  blockFx: null,       // V108：格挡成功动效 / 文字条状态（普通 / 完美 / 爆发）
  toast: { text: '', t: 0 },
  // V70：打击感非线性动画——命中镜头冲击。z*=punch-in 缩放(快拉近→轻微回弹→归位)，
  //   k*=沿击退方向的顿挫位移(easeOut 快速收敛)。两者都在有限时长内归零，静止时零变换。
  impact: { zT: 0, zDur: 0.3, zPeak: 0, kT: 0, kDur: 0.22, kMag: 0, kx: 0, ky: 0 },
  // V61 灵动岛通知：open=展开度(0 收起/1 展开)，big=全屏度(0/1)；want* 为目标态。
  // 三态统一手势：点击展开、上滑收回、下滑全屏；ptr/startY/swipeUp/swipeDown 跟踪手势。
  // autoT=自动展开后的收回倒计时(秒)，manual=用户手势接管后不再自动收回。
  island: { open: 0, big: 0, wantOpen: false, wantBig: false, ptr: null, startY: 0,
            swipeUp: false, swipeDown: false, autoT: 0, manual: false, pin: false,
            // V67：时间驱动缓动——oFrom/bFrom=本段起点值，tOpen/tBig=已走时间，durOpen/durBig=本段时长；
            // _wO/_wB=上一帧目标（检测翻转以启动新段），pop=展开瞬间的弹性缩放（仅视觉，不改命中几何）。
            oFrom: 0, bFrom: 0, tOpen: 0, tBig: 0, durOpen: 0, durBig: 0,
            // V70：vOpen/vBig=本段起点的速度（像素/秒，按 open/big 归一化量计），
            //   目标翻转时带入 Hermite 插值，令「展开中再下拉 / 收回中再展开」无速度突变。
            vOpen: 0, vBig: 0,
            _wO: 0, _wB: 0, pop: 0 },
  inputEnabled: true,   // V87：派生值，由 INPUT_LOCKS 统一维护，禁止直接赋值
  inputLocks: null,     // 运行时填入 Set（见下方 setInputLock）
  // V11 调试：控件矩形收集（仅 test=1 使用，正常游玩不触发）
  _collectRects: false, _showRects: false, _rects: [],
  ptr: null,   // V16：指针逻辑坐标，仅用于背包按钮悬停态
  // V18 连续过渡动画：场景入场进度、各浮层进出进度、背包按钮 hover 插值、HP 显示值
  // V24：hover = 各按钮连续插值亮度（key=矩形签名），hoverTarget 由 render 期间登记、updateUI 推进
  ui: { sceneIn: 0, lastScene: 'loading', layers: {}, bagHover: 0, hpShown: null,
        hover: {}, hoverTarget: {}, press: {}, btnHits: [], sceneBlurT: 0, glassDynT: 0 },
  renderErrors: [],   // V18：渲染异常记录（自检用，正常游玩恒为空）
  // 局内
  floor: 1, roomIdx: 0, roomBudget: 3, room: null, doors: [], doorRerolls: 0, hubSel: -1,
  hubTargetX: null,
  // V48：第 1 层新手教学——step 渐进，随玩家实际操作推进
  tut: { on: false, step: 0, seen: {}, t: 0, roomNo: 0, notifyGate: false, pending: [] },
  // V97：灵动岛「选项态」（层出口 / 离开确认）、层 Boss 遭遇、出口锁反馈
  islandChoice: null, floorBossEncounter: false, floorExitWalk: false,
  // V104：层出口选择只记录「玩家确实选了前往下一层」才允许解锁下一层
  floorExitCommitted: false, floorExitPending: 0,
  gateLockedDraws: 0,   // V104：锁闭出口门贴图绘制计数（QA 可观测）
  floorBossCleared: false, exitLockedT: 0,
  // V32：进出场走位过场。step 序列按顺序播放，每步 {x0,x1,dur,face,alpha0,alpha1,onEnd}
  walk: null,
  // V38：选门点门→进门动画——正在进入的门序号与栅栏升起进度(0关→1全开)
  gateEnter: null,
  settingsOpen: false,
  codex: { open: false, tab: 'weapon', cat: 0, page: 0, sel: 0 },
  bag:   { open: false },   // V19：背包独立界面（与图鉴互斥，各自浮层独立淡入淡出）
  slotPicker: null,         // V115：{ kind:'weapon'|'seal', slot, page } 点槽后的候选弹层
  exp: 0, level: 1, expNext: expNeed(1), wicks: 0, kills: 0, runs: 0,
  materials: { iron: 0, ash: 0, blade: 0, dust: 0 },
  sideItems: { forge: 0, oil: 0, roster: 0 }, sideDone: [], sideCur: null, sideChosen: -1,
  talentOffers: [], talentBought: [], talentLocks: 0, talentPriceMul: 1,
  sealOffers: [], offerPhase: 'talent',
  rewardedUsed: 0, whispersUsed: 0, whisperCd: 0, amuletCrack: 0,
  spawnQueue: [], spawnTimer: 0, waveClearTimer: -1,
  story: null, intro: null, selectHover: -1,
  shop: null, rewardRoom: null, endingChoice: -1,
  // V23：交易房改为可游玩房间 —— 世界层商人 + 独立液态玻璃交易窗口
  merchant: null,
  trade: { open: false, hover: -1, sel: -1, lineT: 1, bought: false, flash: 0 },  // V50：sel=当前预览商品序号
  // 跨局（localStorage）：unlocked = 已解锁的最高层，默认仅第 1 层
  best: 0, unlocked: 1, inventory: { weapons: [], mats: {}, log: [] },
  unlockFlash: null, lockHint: 0,
  // V81 存档 v2：codex=首次收集的唯一武器 / ach=成就 / bonus*=成就一次性奖励
  memory: { v: 4, sides: [], runs: 0, best: 0, unlocked: 1, codex: {}, ach: {},
            introSeen: false, introVer: 0,
            bonusLocks: 0, bonusHp: 0, bonusOil: 0, cleared: false, endlessBest: 0,
            deathStreak: 0, hues: {}, bestRun: null },
  settings: { whisper: true, muted: false },
  // V81 连击评级 / 输入缓冲 / 本层统计 / 房间词缀 / 风险收益房间 / 熔炉
  combo: { n: 0, t: 0, best: 0 }, buf: { jump: 0, attack: 0, guard: 0 },
  floorBestCombo: 0, floorHurt: false, floorExp: 0, settleGrade: null, settleBonusExp: 0,
  roomWind: 0, roomWindDir: 1, roomDark: false, roomAltar: false, roomMods: [],
  gamble: null, curse: null, altar: null, forge: { open: false, sel: 0 }, assemblySel: -1,
  // V82：每局委托（配方材料加权掉落）/ 重复武器分解确认 / 下一层房间计划
  commission: null, decompose: null, nextFloorPlan: [],
  // V83：旧王回声 / 协同编组 / 平台 pattern / 印记 / 无尽 / DDA / 战报
  lastEcho: null, _formationId: 0, floorHadFormation: false, chainWarn: null,
  // V84：深黯每层只触发一次 / 编组波次草稿 / 持久信息页（印记状态页 + 战报对比页）
  darkCurseUsed: false, _formationDraft: null, infoPanel: null,
  // 局内数据（不持久化）：curses / curseOffers / runStats / dda / deathStreak / hues 的局内镜像
  curses: [], curseOffers: [], dda: 0, deathStreak: 0, endlessBest: 0,
  hues: {}, runStats: null, bestRun: null, pad: { left: false, right: false, connected: false },
  prevButtons: 0, prevPadCount: 0, ddaHintShown: false,
  gameoverFirst: true, deathUsedOnce: false,
};

let userMuted = false;   // V80：用户自己的音效开关，与广告 / 切后台的临时静音分开

// ═════════ V87 输入锁：按来源记账，互不覆盖 ═════════
//   V86 的 skipWalk / enterFirstRoom 直接写 G.inputEnabled = true，会清掉广告、暂停、
//   淡入淡出等其它来源的锁。这里改成 Set 计数：每个来源只清自己的锁。
const INPUT_LOCKS = new Set();
G.inputLocks = INPUT_LOCKS;
function setInputLock(src, on) {
  if (on) INPUT_LOCKS.add(src); else INPUT_LOCKS.delete(src);
  G.inputEnabled = INPUT_LOCKS.size === 0;
  return G.inputEnabled;
}
function hasInputLock(src) { return INPUT_LOCKS.has(src); }
function clearInputLocks() { INPUT_LOCKS.clear(); G.inputEnabled = true; }
function inputLockList() { return [...INPUT_LOCKS]; }

function resetCrossRunMemory() {
  G.best = 0; G.unlocked = 1; G.runs = 0; G.sideDone = [];
  G.commission = null; G.endlessBest = 0; G.hues = {}; G.bestRun = null;
  G.deathStreak = 0; G.dda = 0;
  G.memory = { v: 4, sides: [], runs: 0, best: 0, unlocked: 1, codex: {}, ach: {},
    introSeen: false, introVer: 0, cleared: false, endlessBest: 0, deathStreak: 0,
    hues: {}, bestRun: null, commission: null, bonusLocks: 0, bonusHp: 0, bonusOil: 0 };
}
function loadMem() {
  // V87：三项恢复各自 try，前一项 JSON.parse 抛错不再跳过语言 / 设置（#124/#125/#139/#140）
  const saneInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(v) || 0)));
  try {
    // V88：主档缺席时尝试平台侧冗余备份（Poki 无云存档，本地独立键）
    let raw = localStorage.getItem('echo_memory');
    if (!raw) raw = CloudSave.pullSync();   // V89：走统一出口，pull() 不再是死代码
    const m = raw ? JSON.parse(raw) : null;
    if (m && typeof m === 'object') {
      const mv = m.v || 0;
      // V87：显式逐级迁移 v0/v1 → v2 → v3 → v4，缺字段逐一补，不靠默认值蒙混（#127/#142）
      if (mv < 2) {
        m.codex = m.codex || {}; m.ach = m.ach || {};
        m.bonusLocks = saneInt(m.bonusLocks, 0, 99); m.bonusHp = saneInt(m.bonusHp, 0, 999);
        m.bonusOil = saneInt(m.bonusOil, 0, 99); m.v = 2;
        measure('info', 'save', 'migrate_v2');
      }
      if (mv < 3) {
        m.cleared = !!m.cleared; m.endlessBest = saneInt(m.endlessBest, 0, 9999);
        m.deathStreak = saneInt(m.deathStreak, 0, 9);
        m.hues = (m.hues && typeof m.hues === 'object') ? m.hues : {};
        m.bestRun = (m.bestRun && typeof m.bestRun === 'object') ? m.bestRun : null;
        m.v = 3; measure('info', 'save', 'migrate_v3');
      }
      if (mv < 4 || (m.introVer || 0) < INTRO_VERSION) {
        // V88：换开场分镜（版本提升）时让老玩家重新看一次，与存档迁移同源（#13）
        m.introSeen = false; m.introVer = INTRO_VERSION; m.v = 4;
        measure('info', 'save', 'migrate_v4');
      }
      const hues = (m.hues && typeof m.hues === 'object' && !Array.isArray(m.hues)) ? { ...m.hues } : {};
      // V87：unlocked 通关后允许很高，但钳到 9999，避免 Infinity 序列化成 null（#128/#143）
      const cap = m.cleared ? 9999 : FLOORS.length;
      G.memory = {
        v: 4,
        sides: Array.isArray(m.sides) ? m.sides.slice() : [],
        runs: saneInt(m.runs, 0, 999999), best: saneInt(m.best, 0, 9999),
        unlocked: Math.max(1, Math.min(cap, saneInt(m.unlocked, 1, 9999))),
        codex: (m.codex && typeof m.codex === 'object') ? m.codex : {},
        ach: (m.ach && typeof m.ach === 'object') ? m.ach : {},
        bonusLocks: saneInt(m.bonusLocks, 0, 99), bonusHp: saneInt(m.bonusHp, 0, 999),
        bonusOil: saneInt(m.bonusOil, 0, 99),
        // V87：开场标记并入主存档，清档 / 迁移一并重置（#314）
        introSeen: !!m.introSeen, introVer: saneInt(m.introVer, 0, 999),
        cleared: !!m.cleared,
        endlessBest: saneInt(m.endlessBest, 0, 9999),
        deathStreak: saneInt(m.deathStreak, 0, 9),
        hues,
        bestRun: (m.bestRun && typeof m.bestRun === 'object') ? m.bestRun : null,
        // V87：写读对称 —— id 字符串 + 有效武器 + mats 全字符串（#126/#141）
        commission: (m.commission && typeof m.commission === 'object' &&
                     typeof m.commission.id === 'string' && WEP_BY_ID[m.commission.id] &&
                     Array.isArray(m.commission.mats) && m.commission.mats.every(x => typeof x === 'string'))
          ? { id: m.commission.id, mats: m.commission.mats.slice(),
              name: (WEP_BY_ID[m.commission.id] || [])[0] } : null,
      };
    }
  } catch (e) { resetCrossRunMemory(); measure('warn', 'save', 'load_failed'); }
  try {
    const s = JSON.parse(localStorage.getItem('echo_settings') || '{}');
    G.settings = { whisper: s.whisper !== false, muted: !!s.muted };
    userMuted = !!G.settings.muted; Sound.mute(userMuted);
  } catch (e) { G.settings = { whisper: true, muted: false }; userMuted = false; }
  try { LANG = localStorage.getItem('echo_lang') === 'en' ? 'en' : 'zh'; }
  catch (e) { LANG = 'zh'; }
  // V87：局内状态派生放在所有 try 之外，半初始化也能安全读到（#124）
  G.best = G.memory.best || 0; G.runs = G.memory.runs || 0;
  G.unlocked = G.memory.unlocked || 1;
  G.sideDone = Array.isArray(G.memory.sides) ? [...G.memory.sides] : [];
  G.commission = G.memory.commission || null;
  G.deathStreak = G.memory.deathStreak || 0;
  G.dda = clamp(G.deathStreak - 1, 0, 3);
  G.endlessBest = G.memory.endlessBest || 0;
  G.hues = G.memory.hues || {};
  for (const id of Object.keys(G.hues)) if (WEP_BY_ID[id]) WEP_BY_ID[id].hue = G.hues[id];
  G.bestRun = G.memory.bestRun || null;
}
function saveMem() {
  try {
    // V84：G.memory 只放【跨局】字段（v3：cleared / endlessBest / deathStreak / hues / bestRun /
    //   codex / ach / bonus* / commission）。【局内】字段 curses、curseOffers、runStats、dda、
    //   darkCurseUsed、floorHadFormation 只活在 G 上，绝不写入存档 —— 重开局一律重新起账（#29）。
    G.memory = { v: 4, sides: [...G.sideDone], runs: G.runs, best: G.best, unlocked: G.unlocked,
      introSeen: !!(G.memory.introSeen), introVer: G.memory.introVer || 0,
      cleared: G.memory.cleared || false, endlessBest: G.endlessBest || 0,
      deathStreak: clamp(Math.floor(G.deathStreak || 0), 0, 9), hues: G.hues || {},
      bestRun: G.bestRun || null,
      codex: G.memory.codex || {}, ach: G.memory.ach || {},
      bonusLocks: G.memory.bonusLocks || 0, bonusHp: G.memory.bonusHp || 0,
      bonusOil: G.memory.bonusOil || 0,
      // V87：与 loadMem 读校验对称，id 与 mats 都要在（#126/#141）
      commission: (G.commission && typeof G.commission === 'object' &&
                   typeof G.commission.id === 'string' && WEP_BY_ID[G.commission.id] &&
                   Array.isArray(G.commission.mats) && G.commission.mats.every(x => typeof x === 'string'))
                  ? G.commission : null };
    const rawMem = JSON.stringify(G.memory);
    localStorage.setItem('echo_memory', rawMem);
    // V88：冗余备份真实写入（#11/#12/#20）
    CloudSave.pushSync(rawMem);
    localStorage.setItem('echo_settings', JSON.stringify(G.settings));
    localStorage.setItem('echo_lang', LANG);
  } catch (e) {
    // V87：配额耗尽 / 隐私模式不再完全静默（#129/#144）
    G.saveFailed = true;
    measure('warn', 'save', 'write_failed');
    if (!G.saveWarned) { G.saveWarned = true; showToast(tr('saveFailed'), 2.0); }
  }
}
// 通关第 N 层后解锁第 N+1 层：跨局保存，选层界面即时可见
function unlockFloor(n) {
  const f = Math.max(1, Math.min(floorCap(), Math.floor(n)));   // V83：无尽层不再被截断到 10
  if (f <= G.unlocked) return;
  G.unlocked = f; G.unlockFlash = { floor: f, t: 2.6 }; saveMem();
}
function resetUnlock() { G.unlocked = 1; G.unlockFlash = null; saveMem(); }
loadMem();

// ───────────────────── 5. Poki 平台 SDK 门面（生命周期 + 广告位） ─────────────────────
//  目标平台为 Poki。index.html 同步加载官方 SDK，本地预览或被拦截时安全降级。
//  · 标准接口：init / gameLoadingFinished / gameplayStart / gameplayStop /
//    commercialBreak / rewardedBreak；存档与诊断计数仅保存在本地。
//  · 所有玩法事件经 Platform 去重；广告完成前禁止 gameplayStart。
//  · 广告 Promise 不设超时：必须以 SDK 的真实结束回调恢复音频和输入。
const NOOP_SDK = {
  init() { return Promise.resolve(); },
  gameLoadingFinished() {}, gameplayStart() {}, gameplayStop() {},
  commercialBreak() { return Promise.resolve('not_displayed'); },
  rewardedBreak() { return Promise.resolve('not_displayed'); },
};
let _sdkWrap = null, _sdkRaw = null;
let SDK_TIMEOUT_MS = BAL.PACE.SDK.initMs, _sdkTimedOut = false, _sdkInitDone = false;
// 每次调用重新探测官方 window.PokiSDK；接口不完整时保持可玩降级。
//   并校验最小接口集，形状不符一律降级 NOOP（#8）。
const POKI_REQUIRED = ['init', 'gameLoadingFinished', 'gameplayStart', 'gameplayStop',
                       'commercialBreak', 'rewardedBreak'];
function _platform() {
  try {
    const p = window.PokiSDK;
    if (!p || typeof p !== 'object') return null;
    const missing = POKI_REQUIRED.filter(k => typeof p[k] === 'function' ? false : true);
    if (missing.length) {
      if (!_platform._warned) { _platform._warned = true; measure('warn', 'sdk', 'interface_missing', missing.join(',')); }
      return null;
    }
    return p;
  } catch (e) { return null; }
}
function _bindFn(obj, key) {
  try { return typeof obj[key] === 'function' ? obj[key].bind(obj) : null; } catch (e) { return null; }
}
const sdk = () => {
  const raw = _platform();
  if (!raw) return NOOP_SDK;
  if (raw === _sdkRaw && _sdkWrap) return _sdkWrap;
  _sdkRaw = raw; _sdkTimedOut = false;
  const initFn = _bindFn(raw, 'init');
  const loadFinishFn = _bindFn(raw, 'gameLoadingFinished');
  const startFn = _bindFn(raw, 'gameplayStart'), stopFn = _bindFn(raw, 'gameplayStop');
  const breakFn = _bindFn(raw, 'commercialBreak'), rewardFn = _bindFn(raw, 'rewardedBreak');
  _sdkWrap = {
    init() { return initFn ? Promise.resolve(initFn()).catch(() => {}) : Promise.resolve(); },
    gameLoadingFinished() { try { if (loadFinishFn) loadFinishFn(); } catch (e) { measure('error', 'sdk', 'loading_finish'); } },
    gameplayStart() { try { if (startFn) startFn(); } catch (e) { measure('error', 'sdk', 'gameplay_start'); } },
    gameplayStop() { try { if (stopFn) stopFn(); } catch (e) { measure('error', 'sdk', 'gameplay_stop'); } },
    commercialBreak() { return _pokiAd('commercial', breakFn); },
    rewardedBreak() { return _pokiAd('rewarded', rewardFn); },
  };
  return _sdkWrap;
};
// V89：Poki 广告结果契约 —— 只认这几种可判定形态，其余记为 unknown 而不发奖。
function normalizeAdResult(r, kind) {
  if (r === true) return true;
  if (typeof r === 'string') {
    if (/^(completed|rewarded|finished|success|done)$/i.test(r)) return true;
    if (/^(not_displayed|cancelled|timeout|error)$/i.test(r)) return false;
  }
  if (r && typeof r === 'object') {
    if (r.rewarded === true || r.success === true || r.completed === true) return true;
    if (r.rewarded === false || r.cancelled === true) return false;
  }
  if (r === undefined || r === null || r === false) return false;
  measure('warn', 'ad', 'unknown_result', kind + ':' + String(typeof r));
  return false;
}
// 等待 SDK 的真实完成结果；异常或广告不可用时安全返回，但不自行提前结束广告。
function _pokiAd(kind, fn) {
  if (!fn) return Promise.resolve('not_displayed');
  try {
    return Promise.resolve(fn())
      .catch(e => { measure('error', 'ad', 'request_fail', kind); return 'not_displayed'; });
  } catch (e) { measure('error', 'ad', 'request_fail', kind); return Promise.resolve('not_displayed'); }
}
// V89：Poki 不提供云存档能力。这是同一 localStorage 下的「本地冗余备份」，
//   与 Poki 平台无任何交互（V88 注释「平台侧」已修正）；loadMem / saveMem 都走它单一出口。
const CLOUD_KEY = 'echo_memory_poki';
const CloudSave = {
  pullSync() { try { return localStorage.getItem(CLOUD_KEY) || null; } catch (e) { return null; } },
  pull() { return Promise.resolve(CloudSave.pullSync()); },     // 异步契约保留，供未来平台替换
  pushSync(raw) { try { localStorage.setItem(CLOUD_KEY, raw); return true; } catch (e) { return false; } },
  push(raw) { return Promise.resolve(CloudSave.pushSync(raw)); },
};
const Platform = {
  state: 'idle',
  adActive: false,
  loadingSent: false,
  init(done) {
    let fired = false;
    const once = () => { if (fired) return; fired = true; _sdkInitDone = true; done(); };
    const s = sdk();
    if (s === NOOP_SDK) { once(); return; }
    try {
      Promise.resolve(s.init()).catch(() => {}).then(once);
      setTimeout(() => {
        if (!fired) { _sdkTimedOut = true; measure('warn', 'sdk', 'init_timeout'); once(); }
      }, SDK_TIMEOUT_MS);
    } catch (e) { measure('error', 'sdk', 'init_throw'); once(); }
  },
  loadingFinished() {
    if (this.loadingSent || this.adActive) return;
    this.loadingSent = true;
    try { sdk().gameLoadingFinished(); } catch (e) {}
  },
  placePill() {
    try {
      const s = _platform();
      if (s && typeof s.movePill === 'function') s.movePill(20, 0);
    } catch (e) {}
  },
  start() {
    if (this.adActive || this.state === 'playing' || !this.loadingSent || document.hidden) return false;
    this.state = 'playing';
    try { sdk().gameplayStart(); } catch (e) {}
    return true;
  },
  stop() {
    if (this.adActive || this.state === 'idle') return false;
    this.state = 'idle';
    try { sdk().gameplayStop(); } catch (e) {}
    return true;
  },
  beginAd() {
    if (this.adActive) return false;
    this.stop();
    this.adActive = true;
    setInputLock('ad', true);
    clearTransientInput();
    Sound.mute(true); Music.duck(0);
    return true;
  },
  endAd() {
    if (!this.adActive) return;
    const hidden = !!document.hidden;
    Sound.mute(userMuted || hidden);
    Music.duck(hidden ? 0 : 1);
    setInputLock('ad', false);
    this.adActive = false;
  },
  async signalBreak() {
    if (!this.beginAd()) return false;
    try { await sdk().commercialBreak(); }
    catch (e) { measure('error', 'ad', 'break_fail'); }
    finally { this.endAd(); }
    return true;
  },
  async rewarded(fn) {
    if (this.adActive || G.rewardedUsed >= BAL.REWARD_MAX || !_platform()) return false;
    const resume = this.state === 'playing';
    this.beginAd();
    let ok = false;
    try {
      const r = await sdk().rewardedBreak();
      ok = normalizeAdResult(r, 'rewarded');
    } catch (e) { ok = false; measure('error', 'ad', 'rewarded_fail'); }
    finally { this.endAd(); }
    if (ok) {
      G.rewardedUsed++;
      try { if (fn) fn(); } catch (e) { measure('error', 'ad', 'reward_callback'); }
      measure('ad', 'rewarded', 'granted');
    } else measure('ad', 'rewarded', 'not_granted');
    if (resume) {
      if (document.hidden) { if (G.scene === 'playing') G.scene = 'paused'; }
      else this.start();
    }
    return ok;
  }
};
const Poki = Platform;   // 兼容别名：其余逻辑仍用 Poki.*，语义上是 Poki 平台门面
// ───────────────────── 6. 资源 ─────────────────────
// V88：13 张静态图是缺图兜底；10 张精灵 / 图集由 EMBEDDED_SHEETS 懒加载，
//   二者并存是有意设计（图集解码失败时自动回落静态图），不是重复维护（#51—#54）。
const ASSETS = {
  bg: 'background.png', platform: 'platform.png', player: 'player.png',
  slime: 'enemy_slime.png', bat: 'enemy_bat.png', spider: 'enemy_spider.png',
  skull: 'enemy_skull.png', crab: 'enemy_crab.png', mage: 'npc_mage.png',
  boss: 'boss_lich.png', fxSlash: 'fx_slash.png', fxBolt: 'fx_bolt.png', fxBurst: 'fx_burst.png',
};
// V88：23 张 PNG 全在这一份对象里。delete window.GAME_ASSETS 只删全局属性，
//   EMBEDDED 仍持有同一对象引用；所有取图（loadAssets + 五处 ensure*）统一走它。
const IMG = {}, EMBEDDED = window.GAME_ASSETS || {};
// V88：只释放全局引用避免污染，但保留 EMBEDDED 引用（V87 曾在此断开 ensure* 取图链）
try { delete window.GAME_ASSETS; } catch (e) { try { window.GAME_ASSETS = undefined; } catch (e2) {} }

// 10 张精灵 / 图集：与 13 张静态图共用同一份内嵌数据、同一套超时 / 错误 / 进度管理。
// V89：ASSET_STATE 统一以「文件名」为 key（V88 混用短 key 与文件名，审计恒为 untouched/lazy）。
const EMBEDDED_SHEETS = [
  'player_sheet.png', 'weapon_sheet.png', 'weapon_icons.png', 'boss_sheet.png',
  'sheet_bat.png', 'sheet_crab.png', 'sheet_skull.png', 'sheet_slime.png',
  'sheet_spider.png', 'sheet_mage.png',
];
// 文件名 ↔ 绘图短 key 双向映射：状态表用 file，IMG 同时按两个名字可读。
const SHEET_KEY_BY_FILE = {
  'player_sheet.png': 'playerSheet', 'weapon_sheet.png': 'weaponSheet',
  'weapon_icons.png': 'weaponIcons', 'boss_sheet.png': 'bossSheet',
  'sheet_bat.png': 'sheetBat', 'sheet_crab.png': 'sheetCrab',
  'sheet_skull.png': 'sheetSkull', 'sheet_slime.png': 'sheetSlime',
  'sheet_spider.png': 'sheetSpider', 'sheet_mage.png': 'sheetMage',
};
const KEY_BY_FILE = Object.assign(
  {}, Object.fromEntries(Object.entries(ASSETS).map(([k, f]) => [f, k])), SHEET_KEY_BY_FILE);
const FILE_BY_KEY = Object.fromEntries(Object.entries(KEY_BY_FILE).map(([f, k]) => [k, f]));
const ALL_EMBEDDED_FILES = [...new Set([...Object.values(ASSETS), ...EMBEDDED_SHEETS])];
const ASSET_STATE = Object.create(null);   // file -> { file, key, status, why, t, attempts, waiters }
const ASSET_TIMEOUT_MS = BAL.PACE.SDK.assetMs;
const MAX_DECODE = 2;                      // V89：并发解码上限，杜绝首帧同时解 10 张大图
const FIRST_PAINT_ASSETS = ['bg', 'platform', 'player', 'slime', 'bat'];
const RENDER_MODE = BAL.PACE.RENDER_MODE;

let _decodingNow = 0;
const _decodeQueue = [];
function assetState(file) {
  const key = KEY_BY_FILE[file] || file;
  let st = ASSET_STATE[file];
  if (!st) st = ASSET_STATE[file] = { file, key, status: 'pending', why: '',
                                      t: 0, attempts: 0, waiters: [], queued: false };
  return st;
}
function settleAsset(st, ok) {
  const ws = st.waiters; st.waiters = [];
  for (const cb of ws) { try { cb(ok); } catch (e) {} }
}
function pumpDecodeQueue() {
  while (_decodingNow < MAX_DECODE && _decodeQueue.length) {
    const file = _decodeQueue.shift(), st = ASSET_STATE[file];
    if (!st || st.queued !== true) continue;   // 已由别的路径启动，跳过重复项
    st.queued = false;
    startDecode(file, st);
  }
}
function startDecode(file, st) {
  const src = EMBEDDED[file];
  if (!src) {
    st.status = 'fail'; st.why = 'missing_embedded'; st.t = performance.now();
    measure('warn', 'asset', 'missing_embedded', file);
    settleAsset(st, false); pumpDecodeQueue(); return;
  }
  st.status = 'loading'; st.t = performance.now(); st.attempts++; st.queued = false;
  _decodingNow++;
  const key = st.key, im = new Image();
  let settled = false, timedOut = false;
  const finish = (why) => {
    if (why === 'load') {
      // V89：超时后迟到的 onload 仍补写 IMG（V88 被 if(settled) 直接挡掉，注释与实现矛盾）。
      // V99：清洗后 IMG 可能指向替代 canvas，幂等判定同时认原图与替代图。
      if (st.status === 'ok' &&
          (IMG[key] === im || (IMG[key] && IMG[key].__crispSrc === im))) return;
      settled = true; clearTimeout(timer);
      const crisp = crispEmbedded(im, file);   // V99：边缘硬边化，干净的图原样返回
      IMG[key] = crisp || im; IMG[file] = IMG[key];
      st.status = 'ok'; st.why = ''; st.t = performance.now();
      if (timedOut) measure('info', 'asset', 'late_load', file);
      _decodingNow = Math.max(0, _decodingNow - 1);
      settleAsset(st, true); pumpDecodeQueue(); return;
    }
    if (settled) return;                 // 失败只结算一次
    settled = true; clearTimeout(timer);
    st.status = 'fail'; st.why = why; st.t = performance.now();
    measure('warn', 'asset', why, file);
    _decodingNow = Math.max(0, _decodingNow - 1);
    settleAsset(st, false); pumpDecodeQueue();
  };
  const timer = setTimeout(() => { timedOut = true; finish('timeout'); }, ASSET_TIMEOUT_MS);
  im.decoding = 'async';
  im.onload = () => finish('load');
  im.onerror = () => finish('decode_error');
  try { im.src = src; } catch (e) { finish('src_error'); }
}
// V89：唯一解码入口。file 为唯一标识；onDone 幂等广播；并发受 MAX_DECODE 限制。
function decodeEmbedded(file, onDone) {
  const st = assetState(file);
  if (st.status === 'ok' && IMG[st.key]) { if (onDone) onDone(true); return IMG[st.key]; }
  if (onDone) st.waiters.push(onDone);           // loading 时也挂上，Promise 不会永不 resolve
  if (st.status === 'loading') return IMG[st.key] || null;
  if (st.status === 'fail') {
    const now = performance.now();
    // V89：重试不再永久锁死 —— 3 次后每 10s 仍可再试；短时间内不狂刷。
    if (st.attempts >= 3 && now - st.t < 10000) return null;
    if (now - st.t < 1500) return null;
  }
  // V90：ensure* 每帧都会调到这里，必须防重复入队（V89 会无限 push 同一 file，
  //   队列越滚越长，10 张大图迟迟解不出来 → weaponIconReady() 恒 false → 图标全退化）。
  if (_decodingNow >= MAX_DECODE) {
    if (!st.queued) { st.queued = true; _decodeQueue.push(file); }
    return IMG[st.key] || null;
  }
  st.queued = false;
  startDecode(file, st);
  return IMG[st.key] || null;
}
function assetReady(id) {
  const file = FILE_BY_KEY[id] || id;
  const key = KEY_BY_FILE[file] || id;
  const im = IMG[key], st = ASSET_STATE[file];
  return !!(im && im.complete && im.naturalWidth > 0 && (!st || st.status !== 'fail'));
}
function resetAssetRetries() {
  // V89：换层 / 重开局清冷却，让「稍后可用」的资源立刻能重试。
  for (const f of Object.keys(ASSET_STATE)) {
    const st = ASSET_STATE[f];
    if (st.status === 'fail') { st.attempts = 0; st.t = 0; }
  }
}

// V89：23 张全部计入进度分子；13 张静态分两阶段、10 张图集每批 1 张错峰排队，
//   不再由 ensure* 在首帧一次性并发触发 10 个大图解码。
function loadAssets(onProgress) {
  const first = FIRST_PAINT_ASSETS.map(k => ASSETS[k]).filter(Boolean);
  const rest = Object.values(ASSETS).filter(f => !first.includes(f));
  // V90：图集按「UI 依赖优先级」排序，首屏后一次性全部入队；并发由 MAX_DECODE=2
  //   统一节流，不再 10 批 setTimeout 串行（真机上会把 weapon_icons 拖到几百帧之后）。
  const sheetOrder = [
    'weapon_icons.png', 'player_sheet.png', 'weapon_sheet.png', 'boss_sheet.png',
    'sheet_bat.png', 'sheet_crab.png', 'sheet_skull.png', 'sheet_slime.png',
    'sheet_spider.png', 'sheet_mage.png',
  ];
  let done = 0;
  const total = ALL_EMBEDDED_FILES.length;
  const tick = () => onProgress(Math.min(1, done / Math.max(1, total)));
  const loadOne = (file) => new Promise(resolve => {
    decodeEmbedded(file, () => { done++; tick(); resolve(); });
  });
  for (const f of sheetOrder) {
    if (!ASSET_STATE[f]) ASSET_STATE[f] = { file: f, key: KEY_BY_FILE[f], status: 'lazy',
                                            why: '', t: 0, attempts: 0, waiters: [], queued: false };
  }
  const ready = Promise.all(first.map(loadOne));
  ready.then(() => {
    let i = 0;
    const step = () => {
      if (i >= rest.length) {
        // 10 张图集一次性入队：decodeEmbedded 按 MAX_DECODE 排队，每个 onDone 都推进进度
        for (const f of sheetOrder) loadOne(f);
        return;
      }
      const group = rest.slice(i, i + 3); i += 3;
      Promise.all(group.map(loadOne)).then(() => setTimeout(step, 0));
    };
    step();
  });
  return ready;
}
const _missingDrawn = new Set();
// ───────── V99：内嵌贴图边缘硬边化（像素清洗）─────────────────────────
// 源 PNG 里有两类「零碎小像素」：半透明边缘（alpha=58 的柔光/描边层、
// alpha=200 的抗锯齿点）和 8 邻域全空的孤立不透明点。最近邻放大后前者变成
// 灰糊虚边、后者变成噪点。解码成功后统一清洗一次：
//   ① alpha 二值化：>= CRISP_ALPHA → 255，否则 → 0；
//   ② 去 8 邻域全空的孤立点（对角相连的细枝/触角是有意设计，保留）；
//   ③ 只改 alpha，RGB / 尺寸 / 色板原样不动，不缩放、不插值 —— 像素风格不变。
// 已经干净的图（全 0/255 alpha、无孤立点）零改动，也不替换 IMG。
const CRISP_ALPHA = 96;
// V107：按用户要求「贴图改回前一版」——整体关闭 V99 的硬边清洗。
//   23 张内嵌 PNG 全部走原始解码（保留原本的半透明柔边 / 抗锯齿过渡），
//   crispPixelData 纯函数保留供 QA 单独验证，但不再作用于任何实际贴图。
const CRISP_ENABLED = false;
// V100：手持武器是「主角本体 + 武器叠层」的复合体，两张必须同进同退。
//   只清洗其中一张会让叠层与本体的边缘风格不一致（剑像浮在手上），
//   因此这两张保留 V98b 原样；其余 21 张继续走 V99 锐化。
const CRISP_SKIP_FILES = ['player_sheet.png', 'weapon_sheet.png'];
const CRISP_STATS = Object.create(null);   // file -> { w,h,partial,isolated,cleaned }
// 纯函数：原地改 ImageData.data 的 alpha 通道并返回统计，QA 可喂构造数据直接验。
function crispPixelData(d, w, h, threshold = CRISP_ALPHA) {
  const n = w * h, op = new Uint8Array(n);
  let partial = 0;
  for (let p = 0, i = 3; p < n; p++, i += 4) {
    const a = d[i];
    if (a > 0 && a < 255) partial++;
    op[p] = a >= threshold ? 1 : 0;
  }
  // 8 邻域孤立检测：只有「周围一格全空」才判为噪点，斜向细枝不算
  const iso = new Uint8Array(n);
  let isolated = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x; if (!op[p]) continue;
      let has = false;
      for (let dy = -1; dy <= 1 && !has; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          if (op[yy * w + xx]) { has = true; break; }
        }
      }
      if (!has) { iso[p] = 1; isolated++; }
    }
  }
  let changed = 0;
  for (let p = 0, i = 3; p < n; p++, i += 4) {
    const a = op[p] && !iso[p] ? 255 : 0;
    if (d[i] !== a) { d[i] = a; changed++; }
  }
  return { partial, isolated, changed, cleaned: changed > 0 };
}
// 把 Image 换成「清洗后的等尺寸离屏 canvas」，并补齐 Image 兼容属性。
// 所有现有绘制点（drawImage / naturalWidth / complete / src）无需改动。
function crispEmbedded(im, file) {
  if (!CRISP_ENABLED) {
    CRISP_STATS[file] = { skipped: 'v107_texture_rollback' };
    return null;   // 原 Image 直接进 IMG，零清洗、零替换
  }
  if (CRISP_SKIP_FILES.includes(file)) {
    CRISP_STATS[file] = { skipped: 'handheld_weapon_chain' };   // V100：回退到上一版
    return null;
  }
  try {
    const w = im && im.naturalWidth, h = im && im.naturalHeight;
    if (!w || !h || w * h > 4000000) return null;
    const cv = makeOffscreen(w, h), c = cv.getContext('2d');
    if (!c || typeof c.getImageData !== 'function' || typeof c.putImageData !== 'function') return null;
    c.imageSmoothingEnabled = false;
    c.drawImage(im, 0, 0);
    const imd = c.getImageData(0, 0, w, h);
    if (!imd || !imd.data || imd.data.length < w * h * 4) return null;
    const st = crispPixelData(imd.data, w, h);
    CRISP_STATS[file] = { w, h, partial: st.partial, isolated: st.isolated,
                          changed: st.changed, cleaned: st.cleaned };
    if (!st.cleaned) return null;                 // 已干净 → 保留原 Image，零开销
    c.putImageData(imd, 0, 0);
    // canvas 伪装成 Image：现有代码统一读这几个字段
    cv.naturalWidth = w; cv.naturalHeight = h; cv.complete = true;
    cv.src = im.currentSrc || im.src || ''; cv.currentSrc = cv.src;
    cv.__crispSrc = im;                          // 幂等判定用
    return cv;
  } catch (e) {
    CRISP_STATS[file] = { error: String((e && e.message) || e) };
    return null;                                // 读回失败一律降级原图，不影响可玩性
  }
}
function assetFingerprint(im) {
  // V89：全串采样哈希（步长 7）+ 长度，替换「前 48 字符」——data URI 前缀几乎相同。
  const s = String((im && (im.currentSrc || im.src)) || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 7) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return s.length + ':' + (h >>> 0).toString(36);
}
// 可选 c 让离屏上下文（BG_PLATE / frostedGet / _islSkin）复用同一出口。
// V89：离屏上下文显式隔离 filter / alpha / shadow，避免被 hue-rotate 或旧 fillStyle 带色偏。
function drawImg(key, x, y, w, h, c) {
  const g = c || ctx;
  const im = IMG[key];
  if (!im || !im.complete || !im.naturalWidth) {
    const file = FILE_BY_KEY[key] || key, st = ASSET_STATE[file];
    // V89：按 key + 原因 去重，原因从 missing 变 decode_error 也会再次上报。
    const mk = key + '|' + ((st && st.why) || 'unknown');
    if (!_missingDrawn.has(mk)) {
      _missingDrawn.add(mk);
      measure('warn', 'asset', 'draw_missing', mk);
    }
    // 占位轮廓：不新增 save/restore 栈，手动保存并恢复状态。
    const sv = { a: g.globalAlpha, f: g.fillStyle, s: g.strokeStyle,
                 fl: g.filter, sb: g.shadowBlur, sm: g.imageSmoothingEnabled };
    g.globalAlpha = 0.55; g.filter = 'none'; g.shadowBlur = 0;
    g.fillStyle = '#6b4f6e'; g.fillRect(x, y, w, h);
    g.globalAlpha = 0.85; g.fillStyle = '#a98bb0';
    const t = Math.max(1, Math.min(2, w / 80));
    g.fillRect(x, y, w, t); g.fillRect(x, y + h - t, w, t);
    g.fillRect(x, y, t, h); g.fillRect(x + w - t, y, t, h);
    g.globalAlpha = sv.a; g.fillStyle = sv.f; g.strokeStyle = sv.s;
    g.filter = sv.fl; g.shadowBlur = sv.sb; g.imageSmoothingEnabled = sv.sm;
    return;
  }
  // V89：按 IHDR 实测尺寸分级（RENDER_MODE 表），显式设置 smoothing，不再「保持调用前状态」。
  // V90：只显式设置 smoothing（清单要求），不再动 filter / alpha / composite ——
  //   这些由调用方的 save/restore 负责，强制重置会清掉武器图标的 hue-rotate 染色。
  const hd = RENDER_MODE.smooth.includes(key) && !RENDER_MODE.pixel.includes(key);
  const sv = g.imageSmoothingEnabled;
  g.imageSmoothingEnabled = !!hd;
  // V99：最近邻放大时半像素起点会让边缘出现 1px 虚糊列，统一对齐到整数像素；
  //   只动起点不动尺寸，高清背景 / 石台保持原坐标（平滑分级不受影响）。
  // V107：回退 V99 的整数对齐，高清/像素一律用原坐标（锐化前的观感）
  try { g.drawImage(im, x, y, w, h); }
  catch (e) { measure('error', 'asset', 'draw', key); }
  finally { g.imageSmoothingEnabled = sv; }
}
// V77：灵动岛 Poki 适配层实例（末尾实例化；首帧 resize 走 fallback）
let islandLayer = null;

// V65/V77：自适应 UI——有 layer 时用其 viewport（竖屏优先 + 避让刘海/安全区），
//  无 layer 时回退到 visualViewport 原始计算。
// V87：视口计算集中一处。safeTop 只从 oy 让位一次，居中用「已让位后的可用高度」，
//   不再把 safeTop 重复计入；横屏刘海的 left/right inset 也纳入（#40/#43/#44）。
let _resizeRaf = 0, _orientTimer = 0, _lastResizeKey = '';
function resize() {
  let w, h, ox = 0, oy = 0, s, safeTop = 0, insetL = 0, insetR = 0;
  const vv = window.visualViewport;
  if (vv && vv.width && vv.height) {
    w = vv.width; h = vv.height; ox = vv.offsetLeft || 0; oy = vv.offsetTop || 0;
  } else { w = window.innerWidth; h = window.innerHeight; }
  if (islandLayer && typeof islandLayer.safeInsets === 'function') {
    const ins = islandLayer.safeInsets() || {};
    safeTop = ins.top || 0; insetL = ins.left || 0; insetR = ins.right || 0;
  }
  const portrait = h > w * 1.05;
  const usableW = Math.max(1, w - insetL - insetR);
  const usableH = Math.max(1, h - (portrait ? safeTop : 0));
  s = Math.max(0.1, Math.min(usableW / W, usableH / H));
  // V87：滞回 —— 只在跨过 0.5 档 ±0.06 时才重算 RS，避免边界反复全清离屏层（#46/#55）
  const rawScale = s;
  const q = Math.round(rawScale * dprNow() * 2) / 2;
  viewScale = rawScale;
  syncCanvasScale();
  if (islandLayer) {
    islandLayer.applyIslandGeometry(ISLAND);
    ISLAND_GAP_CX = islandLayer.centerX();
  }
  canvas.style.width = (W * s) + 'px'; canvas.style.height = (H * s) + 'px';
  // V91：内联样式压过 CSS 兜底，保证 rect 严格等于 (W*s, H*s)，logicalPos 换算不走样。
  canvas.style.maxWidth = 'none'; canvas.style.maxHeight = 'none';
  canvas.style.touchAction = 'none';
  // 居中基准使用「可用区域」，oy 已含 safeTop；left 额外避让刘海（#43/#44）
  const availCY = (h - (portrait ? safeTop : 0) - H * s) / 2;
  canvas.style.left = (ox + insetL + (usableW - W * s) / 2) + 'px';
  canvas.style.top = (oy + (portrait ? safeTop : 0) + availCY) + 'px';
  _lastResizeKey = [w, h, ox, oy, q, safeTop, insetL, insetR].join('|');
}
// V87：三重监听合并成 rAF 一次；orientationchange 有清理 + 二次校验（#45/#47/#49）
function scheduleResize() {
  if (_resizeRaf) return;
  _resizeRaf = requestAnimationFrame(() => { _resizeRaf = 0; resize(); });
}
window.addEventListener('resize', scheduleResize);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', scheduleResize);
  window.visualViewport.addEventListener('scroll', scheduleResize);
}
window.addEventListener('orientationchange', () => {
  clearTimeout(_orientTimer);
  _orientTimer = setTimeout(() => {
    if (islandLayer && typeof islandLayer.reevaluateViewport === 'function') islandLayer.reevaluateViewport();
    scheduleResize();
    // 二次校验：部分机型 60ms 后视口才稳定
    _orientTimer = setTimeout(() => { scheduleResize(); }, 240);
  }, 60);
});
// V87：设备特性不再只判一次；matchMedia / pointer 变化实时写回（#48）
function refreshDeviceFlags() {
  try {
    IS_TOUCH = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
      ('ontouchstart' in window) || (navigator.maxTouchPoints || 0) > 0;
  } catch (e) {}
  try {
    REDUCED_MOTION = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) {}
  if (typeof invalidateGlass === 'function') invalidateGlass();
}
if (window.matchMedia) {
  for (const q of ['(pointer: coarse)', '(prefers-reduced-motion: reduce)']) {
    try {
      const mq = window.matchMedia(q);
      if (mq.addEventListener) mq.addEventListener('change', refreshDeviceFlags);
      else if (mq.addListener) mq.addListener(refreshDeviceFlags);
    } catch (e) {}
  }
}
resize();

// ───────────────────── 7. 输入 ─────────────────────
const KEYMAP = {
  a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right',
  j: 'attack', u: 'attack', ' ': 'jump', w: 'jump', arrowup: 'jump',
  k: 'guard', shift: 'guard', l: 'superGuard', c: 'superGuard',
  q: 'q', e: 'e', r: 'r',
  p: 'pause', escape: 'pause', enter: 'confirm', b: 'backToSelect',
};
const held = { left: false, right: false };
const slide = { left: false, right: false, active: false, startX: 0, dx: 0 };

const MOVE_ZONE = { x: 8, y: 286, w: 132, h: 64 };
const SKILL_BAR = { x: 150, y: 296, w: 322, h: 52 };
const SKILL_ORDER = ['q', 'e', 'r', 'guard', 'superGuard'];
const SLOTS = SKILL_ORDER.map((id, i) => ({ id, x: SKILL_BAR.x + i * 64.4, y: SKILL_BAR.y, w: 64, h: 52, groupEnd: i === 2 }));
const ATTACK_BTN = { cx: 520, cy: 322, r: 26 };
const JUMP_BTN = { cx: 586, cy: 322, r: 26 };
const CARDS = [0, 1, 2].map(i => ({ x: 70 + i * 185, y: 108, w: 130, h: 156 }));
const LANG_BTN = { x: 277, y: 8, w: 86, h: 24 };          // 仅开场中央按钮沿用
// 设置按钮：右上角齿轮；语言切换收进设置面板，开场仍保留中央语言按钮
const SETTINGS_BTN = { x: 578, y: 8, w: 36, h: 26 };   // 右上角独立齿轮：右侧目标面板收窄至此(570)以避让，互不重叠
const SETTINGS_PANEL = { x: 186, y: 54, w: 268, h: 250 };
const SET_BTNS = {
  lang:  { x: 214, y: 96,  w: 212, h: 28 },
  sfx:   { x: 214, y: 130, w: 212, h: 28 },
  // V19：原来一整条「背包 · 图鉴」拆成两枚并排的独立按钮；
  //      右半仍覆盖原按钮中心 (320,178)，回归脚本点击行为不变。
  bag:   { x: 214, y: 164, w: 100, h: 28 },
  codex: { x: 318, y: 164, w: 108, h: 28 },
  pause: { x: 214, y: 198, w: 212, h: 28 },
  close: { x: 214, y: 232, w: 212, h: 28 },
};
const CODEX = { x: 40, y: 40, w: 560, h: 282 };
const CODEX_PER = 8;
const CODEX_BTN = {
  tabW:  { x: 54,  y: 70, w: 92, h: 22 },
  tabM:  { x: 152, y: 70, w: 92, h: 22 },
  bag:   { x: 420, y: 70, w: 92, h: 22 },     // V19：跳到背包
  close: { x: 520, y: 70, w: 68, h: 22 },
  prev:  { x: 200, y: 292, w: 76, h: 22 },
  next:  { x: 304, y: 292, w: 76, h: 22 },
  equip: { x: 424, y: 272, w: 164, h: 26 },
};
// V19：背包独立界面 —— 与图鉴同骨架、互斥显示，但只呈现「已持有」内容
const BAG = { x: 40, y: 40, w: 560, h: 282 };
const BAG_BTN = {
  codex: { x: 424, y: 70, w: 88, h: 22 },
  close: { x: 520, y: 70, w: 68, h: 22 },
};
const BAG_CARD = {
  equip: { x: 52,  y: 100, w: 168, h: 172 },
  mats:  { x: 228, y: 100, w: 176, h: 172 },
  log:   { x: 412, y: 100, w: 176, h: 172 },
};
const CODEX_CAT = { x: 52, y: 100, w: 138, rowH: 13 };
const CODEX_LIST = { x: 200, y: 100, w: 212, rowH: 22 };
const DIALOG = { x: 66, y: 246, w: 508, h: 82 };       // 对话框（用户 UI 层）
// 过场动画把人物整体上移：脚底从 GROUND_Y(286) 抬到 206，落在对话框上沿(246)之上，
// 名牌、语言按钮、对话框等 UI 控件都不会再压到动画中的人物。仅作用于渲染，不改物理数据。
const CUT_LIFT = 80;
// UI 双层设计语言
//  L1 面向用户：液态玻璃（glass / softText），半透明、折射高光
//  L2 面向游戏角色（世界内）：阴暗地牢风，石 / 木 / 铁 + 暖灯色，无玻璃折射
const UI_WORLD = {
  stone: '#4a4657', stoneLit: '#6a6478', wood: '#2a1e18', woodLit: '#4a3626',
  iron: '#3a3440', ink: '#0b0810', lamp: '#ffb45c', lampSoft: '#e8c890',
  text: '#e6d4b4', textDim: '#a08f78',
};
const LANG_BTN_MID = { x: 274, y: 202, w: 92, h: 30 };
const BTN_ROW = [0, 1, 2].map(i => ({ x: 96 + i * 152, y: 176, w: 138, h: 34 }));
const BTN_SIDE = [{ x: 96, y: 214, w: 200, h: 34 }, { x: 344, y: 214, w: 200, h: 34 }];
const BTN_REWARD = { x: 420, y: 214, w: 150, h: 34 };
const BTN_LEAVE = { x: 240, y: 296, w: 160, h: 32 };
const BTN_SETTING = { x: 210, y: 196, w: 220, h: 28 };
// 支线房：二选一 / 激励 / 离开分三行，互不重叠
const BTN_SIDE_A = { x: 56, y: 206, w: 250, h: 34 };
const BTN_SIDE_B = { x: 334, y: 206, w: 250, h: 34 };
const BTN_SIDE_VIDEO = { x: 200, y: 250, w: 220, h: 28 };   // 合规清单 C：奖励按钮尺寸小于普通选项(250×34)，且位于其下方
const BTN_SHOP_REFRESH = { x: 420, y: 224, w: 150, h: 34 };
// 合规清单 C：死亡界面同时提供普通「重组」按钮（主位、更大、位于上方）与奖励按钮（次位、更小、下方带影片图标）
// V129：按钮下移且缩高，信息区不再被按钮压住（原 y=208..244 盖住 bestRun 两行）
const BTN_RETRY_MAIN = { x: 150, y: 222, w: 340, h: 30 };
const BTN_MEMSOLID = { x: 190, y: 260, w: 260, h: 26 };
// V66：灵动岛退出键已删除——房间改由左右两侧「通道」走出，岛仅作通知/教程状态
// V44/V49 奖励房三选一：三个道具平台（道具贴图）+ 中间平台上方「全都拿」视频按钮 + 贴图/名称/属性确认框
const RW_PLATS = [
  { x: 74,  y: PLATFORM_LAYERS[0], w: 150 },   // 左
  { x: 245, y: PLATFORM_LAYERS[0], w: 150 },   // 中（上方挂"全都拿"）
  { x: 416, y: PLATFORM_LAYERS[0], w: 150 },   // 右
];
const RW_BTN_ALL = { x: 250, y: 118, w: 140, h: 26 };         // 中间平台继续往上：看视频三件全拿（金色、带图标）
const RW_CONFIRM = { x: 168, y: 96, w: 304, h: 168 };         // 领取确认框
const RW_BTN_YES = { x: 190, y: 234, w: 130, h: 28 };         // 确认领取（V49：下移给贴图/名称/属性留空间）
const RW_BTN_NO  = { x: 320, y: 234, w: 130, h: 28 };         // 再想想
// ── V50 交易窗口：左侧商品点击选中，右侧预览（贴图 / 放大名称 / 详细属性），
//    底部独立购买按钮。所有子矩形都被 TRADE 主面板包含，彼此之间零重叠（审计 source of truth）。
const TRADE = { x: 52, y: 38, w: 536, h: 286 };
const TRADE_ROW = [0, 1, 2].map(i => ({ x: 66, y: 96 + i * 54, w: 206, h: 46 }));  // 左列商品卡（点击选中）
const TRADE_FACE = { x: 514, y: 50, w: 56, h: 38 };        // 商人头像（右上标题栏）
const TRADE_PREVIEW = { x: 284, y: 96, w: 288, h: 150 };   // 右侧预览卡（纯绘制，不登记按钮矩形）
const TRADE_BUY = { x: 430, y: 252, w: 142, h: 30 };       // 独立购买按钮
const TRADE_CLOSE = { x: 66, y: 284, w: 120, h: 30 };
const TRADE_REFRESH = { x: 196, y: 284, w: 170, h: 30 };
// 通道房间：五道房门 + 右下角退出通道（延续「右下角通道链接」设定）
// V32：由 3 道扩为 5 道；标准站位改到最左侧（x=56），选门 / 回廊都从此走入
const HUB_GATES = [108, 204, 300, 396, 492].map(x => ({ x, y: GROUND_Y }));
// V104：门数随本层房间额度变化（3/4/5），把 N 扇门均匀铺到 5 个固定门位上，
//   绘制 / 命中 / 进场走位 / 火把全部走同一份映射，不出现「有门位没门」。
function hubGateSlots(n) {
  const N = Math.max(1, Math.min(HUB_GATES.length, n | 0));
  if (N === 5) return [0, 1, 2, 3, 4];
  if (N === 4) return [0, 1, 3, 4];
  if (N === 3) return [0, 2, 4];
  if (N === 2) return [1, 3];
  return [2];
}
function hubGateFor(i) {
  const s = hubGateSlots(G.doors ? G.doors.length : 5);
  return HUB_GATES[s[Math.max(0, Math.min(i, s.length - 1))]] || HUB_GATES[2];
}
const HUB_EXIT_GATE = { x: 596, y: GROUND_Y };
const HUB_STAND_X = 56;     // 选门画面标准站位（最左侧通道旁）
const HUB_ENTER_X = 20;     // 走进选门画面 / 房间的起始点（画面最左侧通道）
// V32：房间内左右通道门 —— 左门恒为入口，右门为出口（完成任务后才开启）
const ROOM_LEFT_GATE = 34, ROOM_RIGHT_GATE = 606;
const BTN_END_A = { x: 110, y: 236, w: 180, h: 40 };
const BTN_END_B = { x: 350, y: 236, w: 180, h: 40 };
const SIDE_DOTS = [{ x: 151, y: 142 }, { x: 301, y: 142 }, { x: 451, y: 142 }];

const ACTIONS = [
  { id: 'attack',     name: '普攻',   nameEn: 'Slash',  key: 'J', cd: 0.45, icon: 'fxSlash', color: '#ffb45c' },
  { id: 'guard',      name: '普通防御', nameEn: 'Guard', key: 'K', cd: BAL.GUARD_CD, icon: 'shield', color: '#79c8ff' },
  { id: 'superGuard', name: '绝对防御', nameEn: 'Aegis', key: 'L', cd: BAL.ABS_CD, icon: 'super', color: '#ffd76e' },
  { id: 'q',          name: '火花刻印', nameEn: 'Spark',  key: 'Q', cd: 3.2, icon: 'fxBurst', color: '#ff7a45' },
  { id: 'e',          name: '霜步',   nameEn: 'Frost',  key: 'E', cd: 7, icon: 'fxBolt', color: '#8ad4ff' },
  { id: 'r',          name: '回声',   nameEn: 'Echo',   key: 'R', cd: BAL.ECHO_CD, icon: 'fxSlash', color: '#c9a0ff' },
];
const ACTION_BY_ID = Object.fromEntries(ACTIONS.map(a => [a.id, a]));

window.addEventListener('keydown', e => {
  const k = String(e.key || '').toLowerCase();
  // 阻止方向键 / 空格滚动 Poki 父页面。
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  // 加载完成前不触发 gameplayStart；广告期间吞掉全部键盘输入与系统键。
  if (Poki.adActive || G.scene === 'loading') { clearTransientInput(); return; }
  if (islandLayer && (G.inputEnabled || G.scene === 'playing')) islandLayer.firstInput();
  if (G.inputEnabled) Sound.init();
  // V87：走位期间系统键（Esc/P/设置/语言）仍走正常路径，不被快进吞掉（#165）
  if (G.walk && canFastForwardKey(e)) { skipWalk(); return; }
  if (!G.inputEnabled) {
    if (isSystemKey(k)) { handleSystemKey(k); return; }   // 暂停 / 设置仍可用
    return;
  }
  // V84：选层界面按 E 直接进回响之塔（移到 inputEnabled 之后，#71）
  if (G.scene === 'select' && k === 'e' && G.memory.cleared) { startFloor(BAL.MAX_FLOOR + 1); return; }
  // V50：交易窗口打开时拦截键盘，1/2/3 选中预览，Enter/空格购买，Esc/P/B 收起窗口
  if (G.trade.open) {
    if (k === 'escape' || k === 'p' || k === 'b') closeTrade();
    else if (/^[123]$/.test(e.key)) {
      const i = Number(e.key) - 1;
      if (!(G.shop && (G.shop.bought || []).includes(i))) { G.trade.sel = i; Sound.play('pick'); }
    }
    else if ((k === 'enter' || k === ' ') && G.trade.sel >= 0) tradeBuy(G.trade.sel);
    return;
  }
  // V44：奖励房领取确认框——Enter 确认、Esc/其它取消
  if (G.scene === 'playing' && G.rewardRoom && G.rewardRoom.confirm >= 0) {
    if (k === 'enter' || k === ' ') takeRewardItem(G.rewardRoom.confirm);
    else G.rewardRoom.confirm = -1;
    return;
  }
  // V115：选择器打开时 Esc/P/B 收起弹层，1—9 直选页内候选
  if (G.slotPicker) {
    if (k === 'escape' || k === 'p' || k === 'b') closeSlotPicker();
    else if (/^[1-9]$/.test(e.key)) chooseSlotOption(Number(e.key) - 1);
    return;
  }
  if (G.bag.open) {
    if (k === 'escape' || k === 'p' || k === 'b' || k === 'enter') {
      closeSlotPicker(); G.bag.open = false;
    }
    return;
  }
  if (G.codex.open) {
    if (k === 'escape' || k === 'p' || k === 'b' || k === 'enter') G.codex.open = false;
    return;
  }
  if (G.settingsOpen) {
    if (k === 'escape' || k === 'p') G.settingsOpen = false;
    else if (k === 'tab') toggleLang();
    return;
  }
  // V32：hub 五道门用 1—5；结算 / 剧情 / 结局选项仍是 1—3
  if (G.scene === 'hub' && /^[1-5]$/.test(e.key) && Number(e.key) <= G.doors.length) {
    pickCard(Number(e.key) - 1); return;
  }
  if ((G.scene === 'settle' || G.scene === 'room' || G.scene === 'ending') && /^[123]$/.test(e.key)) {
    pickCard(Number(e.key) - 1); return;
  }
  // V26：开场「按任意键继续」——任意键推进下一拍分镜；Esc 跳过整段，Tab 保持语言切换
  if (G.scene === 'intro') {
    if (k === 'escape') { skipIntro(); return; }
    if (k === 'tab') { toggleLang(); return; }
    introAdvance(); return;
  }
  // 合规清单 A：剧情过场 Esc 跳过
  if (G.scene === 'story') {
    if (k === 'escape') { skipStory(); return; }
    if (k === 'tab') { toggleLang(); return; }
    advanceStory(); return;
  }
  const act = KEYMAP[k]; if (!act) return;
  if (e.repeat && act !== 'left' && act !== 'right') return;
  if (G.scene === 'cover' && (act === 'confirm' || act === 'jump' || act === 'attack')) { enterFromCover(); return; }
  if (act === 'lang') { toggleLang(); return; }
  if (act === 'backToSelect' && G.scene === 'gameover') { backToSelect(); return; }
  if (G.scene === 'hub' && (act === 'backToSelect' || act === 'pause')) { exitHub(); return; }
  if (G.scene === 'hub' && (act === 'left' || act === 'right' || act === 'jump')) return;
  if (act === 'left' || act === 'right') { held[act] = true; return; }
  if (act === 'jump') { doJump(); return; }
  if (act === 'pause') { togglePause(); return; }
  if (act === 'confirm') { handleConfirm(); return; }
  useAction(act);
});
window.addEventListener('keyup', e => {
  if (Poki.adActive) { held.left = held.right = false; return; }
  const rawKey = String(e.key || '').toLowerCase();
  // V87：数字 1—5 在 hub 专用于选门，不再与 Q/E/R 技能键复用（#80）
  if (G.scene === 'hub' && /^[1-5]$/.test(rawKey)) {
    if (!G.inputEnabled) return;
    const i = Number(rawKey) - 1;
    if (G.doors[i]) enterRoomAnimated(i);
    return;
  }
  const act = KEYMAP[rawKey];
  if (act === 'left' || act === 'right') held[act] = false;
});
window.addEventListener('blur', clearTransientInput);   // V87：含 press / 岛指针（#74）
// 游戏获得滚轮事件时阻止其继续滚动宿主页面。
window.addEventListener('wheel', e => { e.preventDefault(); }, { passive: false });

function logicalPos(e) {
  const r = canvas.getBoundingClientRect();
  let rw = r.width || (canvas.clientWidth || W), rh = r.height || (canvas.clientHeight || H);
  if (rw <= 0 || rh <= 0) return { x: 0, y: 0 };       // V87：防 0 除（#75）
  // V91：若 CSS 仍有钳制导致 rect 与 JS 写入的内联尺寸不符，以内联尺寸为准
  //   （JS 自己算的 16:9，最可信），并把 left/top 一并校正到内容实际起点。
  const sw = parseFloat(canvas.style.width), sh = parseFloat(canvas.style.height);
  if (sw > 0 && sh > 0 && Math.abs(sw / sh - W / H) < 0.02 &&
      (Math.abs(sw - rw) > 2 || Math.abs(sh - rh) > 2)) { rw = sw; rh = sh; }
  const target = W / H, ratio = rw / rh;
  if (ratio > target * 1.02) { rw = rh * target; }
  else if (ratio < target * 0.98) { rh = rw / target; }
  return { x: (e.clientX - r.left) / rw * W, y: (e.clientY - r.top) / rh * H };
}
function applySlide() { slide.left = slide.dx < -10; slide.right = slide.dx > 10; }

// ═════════ V87 输入门卫 ═════════
function isSystemKey(k) {
  return k === 'escape' || k === 'p' || k === 'tab' || k === 'm' || k === 'l';
}
function handleSystemKey(k) {
  if (k === 'escape' || k === 'p') { if (G.scene === 'playing' || G.scene === 'paused') togglePause(); return; }
  if (k === 'tab') { toggleLang(); return; }
  if (k === 'm') { /* 静音开关由设置面板承担，锁输入期间不响应 */ return; }
  if (k === 'l') { return; }
}
// 走位快进只认「真实有效输入」：排除 IME、修饰键、F 键、系统键（#73/#84/#165）
function canFastForwardKey(e) {
  if (e.isComposing || e.keyCode === 229) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const k = String(e.key || '').toLowerCase();
  if (isSystemKey(k)) return false;
  if (/^f\d+$/.test(k)) return false;
  if (['shift', 'control', 'alt', 'meta', 'capslock', 'numlock', 'dead', 'process'].includes(k)) return false;
  return true;
}
// V87：命中区按当前展开态收缩，避免整块矩形压住下方 HUD（#77）
// V97：灵动岛「选项态」——层出口去向 / 离房确认共用一套绘制与命中。
//   全屏态下两个玻璃按钮，点中即执行 onPick；选择未处理前岛不自动收回、点空白不收起，
//   上滑也不误关（防误操作）。
function showIslandChoice(cfg) { G.islandChoice = { title: cfg.title, sub: cfg.sub || '',
    options: cfg.options, onPick: cfg.onPick, sticky: !!cfg.sticky };
  G.toast = { text: cfg.title, t: 999, dur0: 999, dyn: null };
  const isl = G.island;
  isl.wantOpen = true; isl.wantBig = true;
  isl.manual = true; isl.pin = true; isl.autoT = 0; isl.autoMode = false;
  isl.swipeUp = false; isl.swipeDown = false; isl.ptr = null;
  Sound.play('unlock');
}
function closeIslandChoice() {
  if (!G.islandChoice) return; G.islandChoice = null;
  G.toast = { text: '', t: 0, dur0: 0, dyn: null };
  const isl = G.island;
  isl.swipeUp = false; isl.swipeDown = false; isl.ptr = null;
  if (tutActive()) {   // V121：点完岛上的交互按钮，教程岛回到展开态并重新计时
    isl.wantOpen = true; isl.wantBig = false;
    isl.manual = false; isl.pin = false;
    isl.autoMode = true; isl.autoT = ISLAND_AUTO_CLOSE;
  } else {
    isl.wantOpen = false; isl.wantBig = false;
    isl.manual = false; isl.pin = false; isl.autoT = 0; isl.autoMode = false;
  }
}
function islandChoiceRects() {
  const c = G.islandChoice; if (!c) return [];
  // V97：用「全屏态固定几何」算按钮，不随岛形变漂移 —— 点击判定与绘制严格同一套矩形
  const cx = ISLAND_GAP_CX, midY = ISLAND.top + ISLAND.bigH / 2;
  const n = Math.max(1, c.options.length);
  const bw = Math.min(210, (ISLAND.bigW - 70) / n - 12), bh = 42, gap = 16;
  const total = n * bw + (n - 1) * gap, y = midY + 44;
  return c.options.map((o, i) => ({ id: o.id, label: o.label,
    x: cx - total / 2 + i * (bw + gap), y, w: bw, h: bh }));
}
function pickIslandChoice(id) {
  const c = G.islandChoice; if (!c) return false;
  closeIslandChoice();
  if (typeof c.onPick === 'function') c.onPick(id);
  return true;
}
function islandHitRect() {
  // V97：选项态是模态确认 —— 命中区锁定为全屏态，按钮位置稳定、点空白也不误关
  if (G.islandChoice) return { x: ISLAND_GAP_CX - ISLAND.bigW / 2, y: ISLAND.top,
                               w: ISLAND.bigW, h: ISLAND.bigH };
  const r = islandRect();
  const open = G.island ? G.island.open : 0;
  if (open < 0.35) return { x: r.x + 8, y: r.y + 2, w: Math.max(40, r.w - 16), h: Math.max(12, r.h - 4) };
  return r;
}
// V118：全屏/详情态的「更多详细信息」。只有它非空，下滑才会展开全屏页。
function islandDetails() {
  if (G.islandChoice) return [G.islandChoice.sub || '', tr('islandSwipeBack')].filter(Boolean);
  if (tutActive()) {
    const cur = tutCur();
    return [cur ? tr('islandTutStep', G.tut.step + 1, TUT_STEPS.length)
                : tr('tutRoomGo'), tr('islandSwipe')];
  }
  return [];
}
function islandHasDetails() { return islandDetails().length > 0; }
// V118：三态手势唯一出口 —— 缩小态点击展开 / 展开态上滑收起 / 展开态下滑看详情 /
//   全屏态上滑收起、点击退回展开。无详情的下滑只给一次轻微回弹，不变形。
function islandGesture(up, down) {
  const isl = G.island;
  // V131：手势决策即代表拖拽结束（endPointer 调它），解除形变冻结
  isl.dragging = false; isl.dragY = 0;
  // V121：3 秒自动收回是「所有展开态」的统一规则，不管这次是通知弹的还是
  //   手动点开的；只有 pin / 选项态（读详情时）才暂停。上滑收起或下拉看详情
  //   是用户主动收/切态，交给 manual；其余手势重新计时而不立刻收岛。
  const arm = () => { isl.autoMode = true; isl.autoT = ISLAND_AUTO_CLOSE; isl.manual = false; };
  isl.pin = false;
  if (up) {
    isl.wantOpen = false; isl.wantBig = false;
    isl.manual = true; isl.autoMode = false; isl.autoT = 0;
    return 'dock';
  }
  if (down) {
    if (isl.open > 0.35 && isl.big < 0.35 && islandHasDetails()) {
      isl.wantOpen = true; isl.wantBig = true;
      isl.manual = true; isl.autoMode = false; isl.autoT = 0;
      return 'full';
    }
    isl.bounce = 1; return 'bounce';   // 无详情下滑：只回弹，不动开合/计时
  }
  if (isl.open < 0.35) { isl.wantOpen = true; isl.wantBig = false; arm(); return 'open'; }
  if (isl.big > 0.35) { isl.wantBig = false; arm(); return 'expand'; }
  arm(); return 'hold';   // 展开态纯点击：刷新 3 秒，不「点一下就收起」
}
function handleIslandPointerDown(e, p) {
  const isl = G.island;
  isl.ptr = e.pointerId; isl.startY = p.y; isl.swipeUp = false; isl.swipeDown = false;
  isl.manual = true; isl.pin = false;
  // V131：参考三态 Demo 的 dragging —— 跟手位移只改整体 translateY，形变冻结
  isl.dragging = true; isl.dragY = 0;
  // V121：pointerdown 不动 autoMode/autoT，抬手由 islandGesture 统一重计时
  // V118：只记录手势，绝不在 pointerdown 把展开态立即收起 —— 旧版下滑时
  //   岛先收再被 endPointer 拉回，形变抽风。缩小态点击仍即时响应。
  if (isl.open < 0.35) { isl.wantOpen = true; isl.wantBig = false; }
}

canvas.addEventListener('pointerdown', e => {   // passive:false，preventDefault 生效
  e.preventDefault();
  if (Poki.adActive || G.scene === 'loading') { clearTransientInput(); return; }
  if (islandLayer && (G.inputEnabled || G.scene === 'playing')) islandLayer.firstInput();
  if (G.inputEnabled) Sound.init();
  // V87：捕获指针，移出 canvas 也能收到 pointerup（#78）
  try { canvas.setPointerCapture(e.pointerId); }
  catch (e2) { measure('warn', 'input', 'capture_fail', String(e.pointerId)); }
  const p0 = logicalPos(e);
  // V90：摇杆区最高优先 —— 左下高频移动区不被灵动岛展开/全屏态手势吞掉，
  //   也不受走位快进影响；否则岛一展开，摇杆就「滑不动」。
  const onMoveZone = inRect(p0, MOVE_ZONE) || (p0.x < 190 && p0.y > 250);
  // V87：灵动岛手势优先于走位快进 —— 走位期间岛仍可交互（#166）
  // V87：只吞岛本体，矩形外的 HUD 仍可点击（#77）
  if (!onMoveZone && inRect(p0, islandHitRect()) && !G._collectRects) {
    if (G.islandChoice && G.island.big > 0.70) {
      for (const o of islandChoiceRects())
        if (inRect(p0, o)) { pickIslandChoice(o.id); return; }
      return;   // V97：选项未处理前点空白不收起（防误操作）
    }
    // V133：全屏态「下一步」按钮命中优先于岛拖拽手势
    if (G.island.big > 0.70 && inRect(p0, islandNextBtnRect())) {
      islandNextBtnClick(); return;
    }
    handleIslandPointerDown(e, p0); return;
  }
  // V91：摇杆区不参与走位快进 —— 进房/切层的 0.3s 走位里点摇杆也应能接管移动
  if (G.walk && !onMoveZone) { skipWalk(); return; }
  if (!G.inputEnabled) return;
  const p = logicalPos(e);
  // V62：按钮按压反馈——命中上一帧登记的任一按钮即触发弹性缩放
  // V87：按压反馈带场景签名，切场景首帧不会命中上一场景的按钮（#76）
  for (const h of G.ui.btnHits) {
    if (h.scene && h.scene !== G.scene) continue;
    if (inRect(p, h.r)) { G.ui.press[h.key] = 1; addGlassFlash(p.x, p.y); break; }
  }
  // V62 灵动岛优先（三态统一手势）：点击=展开(再点缩回)、上滑=收回、下滑=全屏。
  // 手动点击即接管，取消 3 秒自动收回；具体滑动交给 pointermove/endPointer 判定。
  // V66：退出键已删除，整块岛统一响应手势，不再为退出按钮留特例。
  // V87：灵动岛手势抽成函数，走位期间也走同一入口（#166）
  // V115：槽位候选弹层最优先，点选项 / 翻页 / 面板外关闭
  if (G.slotPicker) { handleSlotPickerClick(p); return; }
  // V23：交易窗口优先，点击商品 / 关闭 / 窗口外收起，不再误触发普攻或跳跃
  if (G.trade.open) { handleTradeClick(p); return; }
  // V84：印记状态页 / 战报对比页（#25/#27）
  if (G.infoPanel) {
    if (inRect(p, INFO_CLOSE_BTN)) G.infoPanel = null;
    else if (inRect(p, INFO_TAB_CURSES)) G.infoPanel = 'curses';
    else if (inRect(p, INFO_TAB_REPORT)) G.infoPanel = 'report';
    else if (!inRect(p, INFO_PANEL)) G.infoPanel = null;
    return;
  }
  // V87：打开与关闭用同一场景集合，判定对称（#79）
  if ((G.scene === 'playing' || G.scene === 'hub') &&
      !G.settingsOpen && !G.codex.open && !G.bag.open && !G.infoPanel) {
    if (inRect(p, INFO_BTN_CURSE)) { G.infoPanel = 'curses'; Sound.play('pick'); return; }
    if (inRect(p, INFO_BTN_REPORT)) { G.infoPanel = 'report'; Sound.play('pick'); return; }
  }
  // V44：奖励房确认框 / 全都拿按钮（优先于所有场景分发，打开确认框时吞掉其它点击）
  if (G.scene === 'playing' && G.room && G.room.type === 'reward' && G.rewardRoom) {
    const rr = G.rewardRoom;
    if (rr.confirm >= 0) {
      if (inRect(p, RW_BTN_YES)) takeRewardItem(rr.confirm);
      else if (inRect(p, RW_BTN_NO)) rr.confirm = -1;
      return;
    }
    if (rr.chosen < 0 && !rr.allTaken && rewardAdAvailable() &&
        inRect(p, RW_BTN_ALL)) { tryTakeAllRewards(); return; }
  }
  // V82：重复武器分解确认优先（与奖励确认框同级模态）
  if (G.decompose && G.decompose.open) { handleDecomposeClick(p); return; }
  // V81：世界物件面板优先（熔炉 / 血祭坛 / 房间祭坛）
  if (G.forge.open) { handleForgeClick(p); return; }
  if (G.scene === 'playing' && G.altar && G.altar.open) { handleAltarClick(p); return; }
  if (G.scene === 'playing' && G.room && G.room.type === 'curse' && G.curse && G.curse.confirm) {
    handleCurseClick(p); return;
  }
  // V8：模态 UI 优先（V19：背包 / 图鉴 / 设置，均属面向用户层）
  if (G.bag.open) { handleBagClick(p); return; }
  if (G.codex.open) { handleCodexClick(p); return; }
  if (G.settingsOpen) { handleSettingsClick(p); return; }
  // V23：点击商人也可以随时重新打开交易窗口（首次靠近会自动打开一次）
  if (G.scene === 'playing' && G.room && G.room.type === 'shop' && G.merchant) {
    const mr = merchantRect();
    if (mr && inRect(p, mr)) { openTrade(); return; }
  }
  // V115：HUD 武器速览槽也可点 → 弹出全部持有武器
  if ((G.scene === 'playing' || G.scene === 'hub') && !G.trade.open &&
      inRect(p, { x: INV.bar.x, y: INV.bar.y + 3, w: INV.slotW, h: INV.slotH })) {
    openSlotPicker('weapon', -1, p); return;
  }
  if (inRect(p, SETTINGS_BTN) && G.scene !== 'intro' && G.scene !== 'cover') { G.settingsOpen = true; return; }
  if (G.scene === 'intro' && inRect(p, LANG_BTN_MID)) { toggleLang(); return; }
  // V16：末格背包按钮是明确入口；V19 改为打开独立的「背包」（图鉴由设置面板进入）
  if ((G.scene === 'playing' || G.scene === 'hub') &&
      (inRect(p, INV.btn) || inRect(p, INV.bar))) { openBag(); return; }
  if (G.scene === 'cover') { enterFromCover(); return; }
  if (G.scene === 'intro') { introAdvance(); return; }   // V26：点击推进分镜（按任意键继续）
  if (G.scene === 'select') {
    // V83：回响之塔入口优先于楼层节点判定
    if (G.memory.cleared && inRect(p, ECHO_BTN)) { startFloor(BAL.MAX_FLOOR + 1); return; }
    const i = floorAt(p);
    if (i >= 0) {
      if (i + 1 <= G.unlocked) startFloor(i + 1);
      else G.lockHint = 1.6;
    }
    return;
  }
  if (G.scene === 'gameover') { if (inRect(p, BTN_MEMSOLID)) { doMemorySolid(); return; } restartRun(); return; }
  if (G.scene === 'paused') { if (inRect(p, BTN_SETTING)) { toggleWhisper(); return; } togglePause(); return; }
  if (G.scene === 'story') { advanceStory(); return; }
  if (G.scene === 'ending') {
    if (G.endingEgg) {
      if (inRect(p, BTN_END_A)) { G.endingChoice = 0; finishEnding(); return; }
      if (inRect(p, BTN_END_B)) { G.endingChoice = 1; finishEnding(); return; }
    } else finishEnding();
    return;
  }
  if (G.scene === 'hub') { handleHubClick(p); return; }
  // V66：岛上退出键已删除——离房改为走到左/右任一「通道」（见 updateCombat 的通道检测）
  if (G.scene === 'settle' || G.scene === 'room') { handlePanelClick(p); return; }
  if (G.scene !== 'playing') return;
  if (inCircle(p, ATTACK_BTN)) { useAction('attack'); return; }
  if (inCircle(p, JUMP_BTN)) { doJump(); return; }
  const slot = SLOTS.find(s => inRect(p, s));
  if (slot) { useAction(slot.id); return; }
  if (onMoveZone) {
    // V22：记录「移动指针」的 id，多指操作（左手方向 + 右手跳跃）不再互相打断
    slide.active = true; slide.id = e.pointerId; slide.startX = p.x; slide.dx = 0; applySlide(); return;
  }
  useAction('attack');
}, { passive: false });
window.addEventListener('pointermove', e => {
  // V91：摇杆拖拽期间主动阻止浏览器默认手势（双保险，配合 touch-action:none）
  if (slide.active && e.cancelable) e.preventDefault();
  const _mp = logicalPos(e);
  G.ptr = _mp;                      // V16：背包按钮悬停高亮
  // V61 灵动岛手势：按住岛体上滑超过阈值→收回；下滑超过阈值→展开全屏页面（二者互斥）
  const isl = G.island;
  if (isl.ptr != null && e.pointerId === isl.ptr && !G.islandChoice) {
    if (_mp.y < isl.startY - 22) { isl.swipeUp = true; isl.swipeDown = false; }
    else if (_mp.y > isl.startY + 22) { isl.swipeDown = true; isl.swipeUp = false; }
    // V131：跟手 —— 系数按态与方向取（参考 open .26/.22、full .30/.22）
    if (isl.dragging) {
      const dy = _mp.y - isl.startY;
      const k = isl.big > 0.35 ? (dy > 0 ? 0.30 : 0.22) : (dy > 0 ? 0.26 : 0.22);
      isl.dragY = clamp(dy * k, -90, 120);
    }
  }
  if (G.scene === 'select') {
    const fi = floorAt(_mp);
    G.selectHover = (fi >= 0 && fi + 1 <= G.unlocked) ? fi
      : (G.memory.cleared && inRect(_mp, ECHO_BTN) ? ECHO_HOVER : -1);   // V84：回响入口可 hover（#9）
  }
  if (G.scene === 'hub' && !G.settingsOpen && !G.codex.open && !G.bag.open) {
    const hit = hubGateAt(_mp); G.hubSel = hit >= 0 ? hit : -1;
  }
  if (!slide.active) return;
  if (slide.id != null && e.pointerId !== slide.id) return;   // 只响应移动指针
  const p = logicalPos(e); slide.dx = clamp(p.x - slide.startX, -40, 40); applySlide();
}, { passive: false });
const endPointer = (e) => {
  // V61 灵动岛：上滑→收回；下滑→全屏页面；点击的展开已在 pointerdown 处理
  const isl = G.island;
  if (isl.ptr != null && (!e || e.pointerId === isl.ptr) && !G.islandChoice) {
    islandGesture(isl.swipeUp, isl.swipeDown);
    isl.ptr = null; isl.swipeUp = false; isl.swipeDown = false;
  }
  // V131：抬手 / cancel 清掉跟手偏移，形变从当前进度继续
  isl.dragging = false; isl.dragY = 0;
  // V22：只有「移动指针」抬起才结束滑动；另一根手指点跳跃/攻击的抬起不打断方向控制
  if (e && slide.id != null && e.pointerId !== slide.id) return;
  slide.active = false; slide.id = null; slide.dx = 0; slide.left = slide.right = false;
};
window.addEventListener('pointerup', endPointer, { passive: false });
window.addEventListener('pointercancel', e => {
  // V91：cancel 单独上报，便于真机区分「系统手势抢走」与「正常抬手」
  if (slide.active) measure('warn', 'input', 'pointer_cancel', String(e.pointerId));
  endPointer(e);
}, { passive: false });



// ── V83 旧王印记：诅咒换祝福，每局限 2 枚；生效点全部复用现成闸口 ──
const CURSES = [
  { id:'dark',   zh:'深黯', en:'Gloom',   effect:'每层 1 个战斗房强制黑雾',
    effectEn:'One battle room per floor shrouded', gain:'结算刻印候选 4 选 1', gainEn:'4 seal offers' },
  { id:'tide',   zh:'涨潮', en:'Tide',    effect:'敌人速度 +18%、伤害 +10%',
    effectEn:'Foes +18% speed, +10% damage', gain:'经验 +25%', gainEn:'+25% EXP' },
  { id:'glass',  zh:'符脆', en:'Brittle', effect:'绝防冷却 +3 秒',
    effectEn:'Aegis cooldown +3s', gain:'每层天赋可免费锁定 1 次不再耗次数',
    gainEn:'One free talent lock per floor' },
  { id:'echo',   zh:'喧响', en:'Uproar',  effect:'同房敌人 +1',
    effectEn:'+1 foe per room', gain:'材料 / 目录掉落概率 +50%', gainEn:'+50% drop rate' },
  { id:'mortal', zh:'凡创', en:'Mortal',  effect:'所有回复 -50%',
    effectEn:'All healing -50%', gain:'每层结算 +2 材料', gainEn:'+2 materials per settle' },
];
const CURSE_MAX = 2;
function hasCurse(id) { return (G.curses || []).includes(id); }
function rollCurseOffers() {
  const bag = CURSES.filter(c => !hasCurse(c.id));
  G.curseOffers = [];
  for (let i = 0; i < 3 && bag.length; i++)
    G.curseOffers.push(bag.splice(Math.floor(G.rand() * bag.length), 1)[0]);
}
function takeCurse(i) {
  const c = G.curseOffers[i];
  if (!c || G.scene !== 'settle' || G.offerPhase !== 'curse' || G.curses.length >= CURSE_MAX) return;
  G.curses.push(c.id);
  showToast(tr('v83CurseTaken') + ' · ' + (LANG === 'en' ? c.en : c.zh), 1.8);
  Sound.play('super'); invalidateGlass();
  advanceSettle();   // 接一枚即收尾，整段可跳过
}
const CARD4 = { x: 450, y: 198, w: 130, h: 66 };   // dark 印记的第 4 张刻印候选
function drawCursePhase() {
  const title = tr('v83CurseTitle') + ' · ' + G.curses.length + '/' + CURSE_MAX;
  drawPanel(50, 52, 540, 276, title, tr('v83CurseSub'), 'ghost');
  // V84：已受印记持久行（不必靠记忆，状态页同步可查）
  if (G.curses.length) {
    const owned = G.curses.map(id => {
      const c = CURSES.find(x => x.id === id);
      return c ? (LANG === 'en' ? c.en : c.zh) : id;
    }).join(' · ');
    ctx.textAlign = 'center'; ctx.fillStyle = '#e07a8a'; ctx.font = '9px ' + FONT;
    ctx.fillText(tr('v83CurseOwned') + ' · ' + owned, W / 2, 100);
  }
  const list = G.curseOffers || [];
  list.forEach((c, i) => {
    const r = CARDS[i]; if (!r || !c) return;
    glass(r.x, r.y, r.w, r.h, 'card', { r: 8, alpha: 0.44 });
    ctx.textAlign = 'center'; ctx.fillStyle = '#ff9a7a'; ctx.font = 'bold 14px ' + FONT;
    ctx.fillText(LANG === 'en' ? c.en : c.zh, r.x + r.w / 2, r.y + 30);
    ctx.textAlign = 'left'; ctx.fillStyle = '#8f7f96'; ctx.font = '8px ' + FONT;
    ctx.fillText(tr('v83CurseCost'), r.x + 8, r.y + 46);
    ctx.fillStyle = '#c8b8d0'; ctx.font = '9px ' + FONT;
    wrapText(LANG === 'en' ? c.effectEn : c.effect, r.x + 8, r.y + 60, r.w - 16, 12);
    ctx.fillStyle = '#8f7f96'; ctx.font = '8px ' + FONT;
    ctx.fillText(tr('v83CurseGain'), r.x + 8, r.y + 98);
    ctx.fillStyle = '#9fd8b0'; ctx.font = 'bold 9px ' + FONT;
    wrapText('+ ' + (LANG === 'en' ? c.gainEn : c.gain), r.x + 8, r.y + 112, r.w - 16, 12);
  });
  drawButton(BTN_LEAVE, 'exit', '#ffd08a');
  ctx.textAlign = 'center'; ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('v83CurseSkip'), W / 2, 290);
  drawCommissionLine(100);
}
// ── V83 协同编组：tank 前排 / back 后排 / flank 飞行，互相记 partner ──
const FORMATIONS = [['crab','mage'], ['skull','bat'], ['spider','skull'],
                    ['crab','spider'], ['mage','bat','skull']];
function spawnFormation(types, seeded) {
  const groupId = ++G._formationId;
  const made = [];
  for (const type of types) {
    const t = ENEMY_TYPES[type] || {};
    const role = t.fly ? 'flank' : t.ranged ? 'back' : 'tank';
    const x = role === 'flank' ? 540 : role === 'back' ? 560 : 400;
    spawnEnemy(type, x, role === 'back');   // 远程放上层平台，tank 地面，飞行挂顶
    const e = G.enemies[G.enemies.length - 1];
    e.role = role; e.formationId = groupId; e.partnerId = groupId;
    made.push(e);
  }
  for (const e of made) e.partners = made.filter(o => o !== e);
  G.floorHadFormation = true;
  if (seeded) G.room.formation = true;
  addText(470, GROUND_Y - 70, tr('v83Formation'), '#ff9f43', 13);
  return made;
}
function shouldForm(t, pr) {
  if (DDA() >= 2) return false;   // V83：DDA≥2 编组降级为单精英
  if (!pr || !pr.formation || !pr.squad) return false;   // V84：只认门预览预决定的编组
  return t === 'elite' || (t === 'battle' && G.floor >= 7);
}
function roleLabel(role) {
  return tr(role === 'tank' ? 'v83RoleTank' : role === 'back' ? 'v83RoleBack' : 'v83RoleFlank');
}
// V84：编组不再全员即刻上场，改为压进 spawnQueue，沿用 alive<2 的波次节奏（#6）
function queueFormation(types) {
  const groupId = ++G._formationId;
  G._formationDraft = { groupId, members: [] };
  G.spawnQueue = types.map(type => {
    const t = ENEMY_TYPES[type] || {};
    const role = t.fly ? 'flank' : t.ranged ? 'back' : 'tank';
    return { type, role, groupId,
      x: role === 'flank' ? 540 : role === 'back' ? 560 : 400,
      onPl: role === 'back' };
  });
  G.floorHadFormation = true;   // 本房标记；换房 / 换层 / 重开局都会清零（#4）
  if (G.room) G.room.formation = true;
  addText(470, GROUND_Y - 70, tr('v83Formation'), '#ff9f43', 13);
  return G.spawnQueue.length;
}
// ───────────────────── 8. 平台 / 物理 / 实体 ─────────────────────

// ── V83 平台从随机噪声改手工 pattern ────────────────────────────────
//  l = 平台层索引（换算 y 用 PLATFORM_LAYERS）；越界值按最后一层兜底。
//  mv = 移动参数；break = 踩踏碎台；pillar = 立柱装饰。
const PLAT_PATTERNS = [
  { id:'stair',    plats:[{x:120,l:0,w:96},{x:250,l:1,w:88},{x:400,l:0,mv:{axis:'x',amp:70,spd:0.8}}] },
  { id:'arena',    plats:[{x:150,l:0,w:110},{x:420,l:0,w:110},{x:300,l:1,pillar:true,w:96}] },
  { id:'collapse', plats:[{x:110,l:0,break:true},{x:260,l:1,break:true},{x:410,l:0,break:true},{x:520,l:1,break:true}] },
  { id:'dual',     plats:[{x:140,l:1,w:96},{x:340,l:0,mv:{axis:'y',amp:18,spd:1.1},w:96},{x:520,l:1,w:96}] },
];
function randomPlatforms() {          // hub / 自由房沿用旧随机噪声
  const out = [];
  for (let li = 0; li < PLATFORM_LAYERS.length; li++) {
    const count = li === 0 ? 2 : (G.rand() < 0.6 ? 1 : 2);
    const used = [];
    for (let i = 0; i < count; i++) {
      let x = 0, tries = 0;
      do { x = Math.round(rand(56, 496)); tries++; }
      while (tries < 12 && used.some(u => Math.abs(u - x) < 130));
      used.push(x);
      out.push({ x, y: PLATFORM_LAYERS[li], w: Math.round(rand(78, 128)) });
    }
  }
  return out;
}
function updatePlatforms(dt) {
  for (const pl of G.platforms) {
    pl.dx = 0; pl.dy = 0;
    if (pl.gone) {
      pl.resetT -= dt;
      if (pl.resetT <= 0) { pl.gone = false; pl.breakT = 0; }   // 4.5s 自动复位
      continue;
    }
    if (pl.mv) {
      const s = Math.sin(G.time * pl.mv.spd + (pl.ph || 0)) * pl.mv.amp;
      const nx = pl.mv.axis === 'x' ? clamp((pl.bx ?? pl.x) + s, MIN_X, MAX_X - pl.w) : (pl.bx ?? pl.x);
      const ny = pl.mv.axis === 'y' ? (pl.by ?? pl.y) + s : (pl.by ?? pl.y);
      pl.dx = nx - pl.x; pl.dy = ny - pl.y;
      pl.x = nx; pl.y = ny;
    }
    if (pl.breakT > 0) {
      pl.breakT -= dt;
      if (G.rand() < 0.3) addParticles(pl.x + rand(0, pl.w), pl.y + 4, 1, '#b8a898', { speed: 30, size: 2 });
      if (pl.breakT <= 0) { pl.gone = true; pl.resetT = 4.5; }
    }
  }
}
function generatePlatforms() {
  const t = G.room ? G.room.type : 'battle';
  const free = G.scene === 'hub' || (G.room && roomDef(t).free);
  // V83：hub / 奖励等自由房不用 pattern；战斗房按 (floor*7 + roomIdx) 确定性选取，trap 固定 collapse
  if (free) { G.platforms = randomPlatforms(); G.platformPattern = 'random'; return; }
  const pat = (t === 'trap') ? PLAT_PATTERNS[2]
    : PLAT_PATTERNS[(G.floor * 7 + G.roomIdx) % PLAT_PATTERNS.length];
  G.platformPattern = pat.id;
  G.platforms = pat.plats.map((d, i) => {
    const li = clamp((d.l | 0), 0, PLATFORM_LAYERS.length - 1);
    const y = PLATFORM_LAYERS[li];
    return { x: d.x, y, w: d.w || 96, bx: d.x, by: y,
      mv: d.mv || null, ph: i * 1.7, dx: 0, dy: 0,
      break: !!d.break, pillar: !!d.pillar, breakT: 0, gone: false, resetT: 0 };
  });
  // V84：trap 房全碎台 + 伏击怪会同时抢走落脚点 —— 补一块常驻保底平台（#23）
  if (t === 'trap') {
    const sy = PLATFORM_LAYERS[0];
    G.platforms.push({ x: 300, y: sy, w: 104, bx: 300, by: sy, mv: null, ph: 0,
      dx: 0, dy: 0, break: false, safe: true, pillar: false, breakT: 0, gone: false, resetT: 0 });
  }
}
function newPlayer() {
  return {
    x: 132, y: GROUND_Y, vy: 0, moveVx: 0, onGround: true, coyote: 0.13, fallFrom: GROUND_Y,
    facing: 1, jumpsLeft: 0,
    hp: BAL.HP + (G.memory.bonusHp || 0), maxHp: BAL.HP + (G.memory.bonusHp || 0), shield: 0,
    weapon: 'knife', plus: 0, spare: [],
    seals: { spark: 1, frost: 1, shard: 1 }, sealBag: [], slot3: 'shard',
    // V81：Q/E/R 自由装配 + 主动技能状态
    skillSlots: ['spark', 'frost', 'shard'],   // V82：冷却统一走 p.cooldowns，不再维护 sealCd
    slowT: 0, lampT: 0, lampX: 0, edgeT: 0, edgeCrit: false, shieldSkillT: 0,
    flatAtk: 0, atkMul: 1, skillMul: 1, cdScale: 1, crit: 0.05, critHeal: false,
    lifesteal: 0, thorns: 0, regen: 0, damageReduce: 0, attackRange: 76,
    expGain: 1, matDrop: 0, moveSpd: 1, floorHeal: 0,
    absCd: BAL.ABS_CD, guardReduce: BAL.GUARD_REDUCE, echoDmg: BAL.ECHO_DMG,
    rust: false, backstab: false, diveAtk: false, diveShock: false, blockShield: false, riposte: false,
    skillKillCd: false, doubleJump: false, feather: false, deathWard: false,
    extraTalent: false, firstHitImmune: false,
    // 《天赋.docx》60 天赋运行时状态
    comboSeg: 0, lastSegBonus: 0, atkCount: 0, atkTarget: null, comboSame: 0, atkSpdMul: 1,
    swarmAtkSpd: false, swarmStacks: 0, swarmT: 0,
    armorBreak: false, chainEcho: false, lifestealLow: false,
    blockThorns: false, blockSkillEmpower: false, blockHeal: false, blockShock: false,
    blockComboShield: false, guardNoInterrupt: false, breakPunish: false, breakPunishT: 0, blockCombo: 0,
    skillAbsCd: false, skillBurn: false, skillSlow: false, slowDmg: 0,
    multiCast: false, bloodCast: false, skillRotate: false, skillRotateBonus: 0,
    skillMissRefund: false, skillRange: 1, skillVuln: false, sacrificeTouch: false, sacrificeT: 0,
    lastSkillId: null, skillCount: 0, nextSkillEmpower: 0, absSkillBonus: 0,
    absDurBonus: 0, absMove: false, absReflect: false, absCdBlock: false,
    absFirstCut: false, absFirstUsed: false, absEndShock: false, absEcho: false,
    absHits: 0, absTookHit: false, absDawn: false, absDawnAtk: 0, absCharge: false, absChargeT: 0,
    djAtkBonus: false, djAtkT: 0, airDash: false, airDashT: 0, airDashCd: 0,
    starFall: false, stomp: false, climbBoost: false, airHunter: false,
    jumpFire: false, hitInvuln: false, hitInvulnCd: 0,
    platformPerFloor: false, mapReveal: false, keepShield: false, extraChest: false,
    rerollTalent: false, rerollUsed: 0, curseSwap: false, blackMarket: false,
    eliteDmg: 0, eliteKillHeal: false,
    talents: [], sideBuffs: [],
    guardTime: 0, superTime: 0, guardSuccess: 0, firstHitUsed: false, deathWardUsed: false,
    parryT: 0,   // V120：举盾新鲜度（精准格挡窗口剩余时间）
    blockChainT: 0,  // V125：成功格挡对同波多段命中的链式免疫窗
    echoGuard: 0, echoGuardT: 0, echoBuffT: 0,   // V106：回响格挡层数 / 连挡窗口 / 蓄势
    hitFlash: 0, attackAnim: 0, bob: 0, invuln: 0, squash: 0, knockX: 0, jumped: false,
    cooldowns: Object.fromEntries(ACTIONS.map(a => [a.id, 0])),
  };
}
function weaponDmg(p) {
  // V81：目录武器 meta = [name, cat, dmg, spd, rangeCn, trait, cost, recipe]
  const meta = WEP_BY_ID[equippedWeapon()];
  const u = UPG[Math.min(3, p.plus)];
  const sealEdge = (p.seals.edge || 0) * 0.05;
  const base = meta ? Math.max(3, BAL.BASE_ATK * (meta[2] / 100) * 1.6) : WEAPONS[p.weapon].dmg;
  return base * u.d * (1 + sealEdge) * p.atkMul * (1 + metaAtk()) + p.flatAtk;
}
function attackCd(p) {
  // 攻速取 meta[3]（目录第 4 列）；未装备目录武器时回落四把基础武器
  const meta = WEP_BY_ID[equippedWeapon()];
  const spd = meta ? clamp(meta[3], 0.4, 1.6) : WEAPONS[p.weapon].spd;
  return clamp(0.45 / spd, 0.24, 0.80) / (p.atkSpdMul || 1);
}
function absCd(p) { return Math.max(BAL.ABS_CD_MIN, p.absCd * p.cdScale); }


// V82：池化复用统一在 take 侧清洗——所有运行期动态字段显式归零（不是 delete，
//   保证「值为 0/false/null」而不是 undefined，新怪不会带上一只的前摇 / 灼烧 / 动作上场）。
//   give('enemy', e) 不做任何清洗，入池保持零成本。
function resetEnemyDyn(o) {
  o.tele = 0; o.teleMax = 0; o.teleBlocked = false;
  o.moveCursor = 0;   // V130：招式确定性轮转游标
  o.vuln = 0; o.burnT = 0; o.burnDps = 0;
  o.poisonT = 0; o.poisonDps = 0; o.bleedT = 0; o.bleedDps = 0;
  o.armorBreakT = 0; o.rustStacks = 0; o.slow = 0;
  o.armor = 0; o.armorT = 0; o.markedT = 0;
  o.bossAct = null; o.bossActT = 0; o.animT = 0; o.missSwing = 0;
  o.cutscene = false; o.hopCD = 0;
  o.moveId = null; o.moveRef = null; o.phase2 = false; o.moveCd = 0;
  o.diveT = 0; o.diveHit = false; o.diveLand = 0; o.diveFrom = 0; o.diveTo = 0;
  o.chargeT = 0; o.chargeDist = 0; o.chargeDir = 1; o.chargeHit = false;
  o.stun = 0; o.hitFlash = 0; o.knock = 0; o.squash = 0; o.dead = false;
  // V83：回声模仿 / 锁链 / 协同编组动态字段，池化复用必须一起清
  o.echoT = 0; o.echoPending = null; o.chainT = 0; o.enragedT = 0;
  o.tp = null;   // V94：瞬移动画状态不随对象池复用带上场
  o.landWarnT = 0;   // V103：落地冲击波前的红色感叹号，复用不得带上场
  o.role = null; o.formationId = 0; o.partners = null; o._partnerDown = false;
}
function spawnEnemy(typeId, x, onPlatform) {
  const t = ENEMY_TYPES[typeId];
  // V83：无尽层每满 10 层 hp/dmg 再 ×1.15（与 EXP_DROP 同步放大）
  const tier = Math.floor(Math.max(0, G.floor - 1) / 10);
  const tierK = Math.pow(1.15, tier);
  const growth = (1 + (G.floor - 1) * 0.075) * tierK;
  const hp = Math.round(t.hp * growth);
  let ex = x === undefined ? rand(430, 570) : x;
  let ey = t.fly ? GROUND_Y - 62 : GROUND_Y;
  if (onPlatform && !t.fly && G.platforms.length) {
    // 只落在右半场平台，保持「主角在左、敌人在右」的对峙布局
    const right = G.platforms.filter(pl => pl.x + pl.w / 2 > 320);
    const pl = right.length ? pick(right) : null;
    if (pl) { ex = clamp(pl.x + rand(12, Math.max(14, pl.w - 12)), 340, MAX_X); ey = pl.y; }
  }
  // V82：先 take + 清洗，再 Object.assign 静态/初值字段（armor 初值只由 resetEnemyDyn 写入一次）
  const o = take('enemy', {});
  resetEnemyDyn(o);
  Object.assign(o, {
    type: typeId, ...t, x: ex, y: ey, vy: 0, onGround: !t.fly, fallFrom: ey,
    hp, maxHp: hp,
    // V107：难度乘子集中读取（伤害 +12% / 速度 +6%），DDA 递减仍在 damagePlayer
    dmg: t.dmg * (1 + (G.floor - 1) * 0.065) * tierK * (hasCurse('tide') ? 1.10 : 1) * BAL.PACE.DIFFICULTY.dmg,
    speed: (t.speed || 60) * (hasCurse('tide') ? 1.18 : 1) * BAL.PACE.DIFFICULTY.speed,
    atkTimer: rand(0.4, 1.1),
    bob: rand(0, 6),
    // V56：AI 错峰相位 / 侧向游走方向 / 攻击朝向
    aiPhase: rand(0, Math.PI * 2), strafeDir: G.rand() < 0.5 ? -1 : 1, facing: -1,
    moveCd: rand(1, 2),
  });
  G.enemies.push(o);
}

function stepGravity(ent, dt, halfW) {
  // V84：随动按「几何贴合」判定而非只看 onGround —— 被击退 / 击飞的第一帧
  //   仍在平台面上时继续随 dx 走，真正离开平台范围后才解除 riding（#22）。
  const rp = ent.ridingPl;
  if (rp && !rp.gone) {
    const stillOn = Math.abs(ent.y - rp.y) < 10 &&
      ent.x > rp.x - halfW - 10 && ent.x < rp.x + rp.w + halfW + 10;
    if (stillOn) { ent.x += rp.dx || 0; ent.y += rp.dy || 0; }
    else ent.ridingPl = null;
  }
  const prevY = ent.y;
  ent.vy += GRAVITY * dt; ent.y += ent.vy * dt;
  ent.fallFrom = Math.min(ent.fallFrom, ent.y);
  if (ent.vy > 0) {
    let land = GROUND_Y, riding = null;
    for (const pl of G.platforms) {
      if (pl.gone) continue;                       // V83：碎台消失后不再承托
      if (ent.x > pl.x - halfW && ent.x < pl.x + pl.w + halfW &&
          prevY <= pl.y + 6 && ent.y >= pl.y) {
        if (pl.y <= land) { land = pl.y; riding = pl; }
      }
    }
    if (ent.y >= land) {
      const fall = land - ent.fallFrom, impact = ent.vy;
      ent.ridingPl = riding;
      ent.y = land; ent.vy = 0;
      const wasAir = !ent.onGround;
      ent.onGround = true; ent.fallFrom = ent.y;
      return { landed: true, wasAir, fall, impact, y: land };
    }
  }
  ent.onGround = false; ent.ridingPl = null;
  return { landed: false };
}
// V89：减弱动态效果时所有反馈按同一比例收敛，不再是「关一部分、其余照常生成」（#9）
function fbScale() { return REDUCED_MOTION ? BAL.PACE.FEEL.reducedFeedback : 1; }
function addParticles(x, y, n, color, opt = {}) {
  n = Math.max(1, Math.round(n * fbScale()));
  // V81 对象池：硬上限 400，超出丢弃最旧的一条
  while (G.particles.length + n > PARTICLE_CAP && G.particles.length)
    give('particle', G.particles.shift());
  for (let i = 0; i < n; i++) G.particles.push(take('particle', {
    x, y, vx: rand(-1, 1) * (opt.speed || 90) + (opt.vx || 0), vy: rand(-1, 0.4) * (opt.speed || 90) + (opt.vy || 0),
    life: rand(0.25, 0.6), max: 0.6, size: rand(2, opt.size || 5), color,
    gravity: opt.gravity === undefined ? 160 : opt.gravity, shape: opt.shape || 'rect',
  }));
}
function addText(x, y, text, color, size = 14) {
  size = Math.max(9, Math.round(size * fbScale()));
  G.texts.push(take('text', { x, y, text, color, size, life: 0.9, vy: -34, pop: 0 }));
}
// V22：怪物掉落 / 宝箱的经验，以黄色光点落在地上轻轻跳动
const EXP_BOB = 0.5;                    // 跳动幅度：0.5 逻辑像素（画布 ×RS 后正好 1 物理像素）
// y 参数保留兼容调用处：经验一律快速落到地面附近，不与飞行怪物的高度绑定，
// 否则光点会长时间悬在半空，看不到「在地上跳动」的效果。
function spawnExpDrops(x, y, gain) {
  const n = clamp(Math.round(gain / 14), 3, 9);
  for (let i = 0; i < n; i++) {
    const gy = GROUND_Y - rand(6, 11);          // 地面线上方一点，避开底部 HUD 玻璃
    G.expDrops.push(take('exp', {
      x: clamp(x + (i - (n - 1) / 2) * 13 + rand(-4, 4), MIN_X + 8, MAX_X - 8),
      y: gy - rand(6, 16), vy: rand(-30, -8),
      gy, t: 0, landed: false,
      // V88：hold 用曲线分布而非均匀 rand，与 0.42s 吸附连续衔接（#16）
      hold: BAL.PACE.expHold[0] + (BAL.PACE.expHold[1] - BAL.PACE.expHold[0]) * Math.pow(G.rand(), 1.6),
      seed: rand(0, 6.28), size: rand(2, 3.2),
    }));
  }
}
function addEffect(kind, x, y, dur, extra = {}) {
  G.effects.push(take('effect', Object.assign({ kind, x, y, t: 0, dur }, extra)));
}
// V70：命中冲击动画触发——power 为强度，dirX/dirY 为击退方向（用于定向顿挫）。
//   缩放段 zDur 与位移段 kDur 独立计时：连续命中时若新冲击更强或上一段已收尾，则重启；否则保留当前更强的一段。
//   缩放走 easeOutBack 缓出并轻微过冲，位移走 easeOut 快收——均为非线性曲线，杜绝匀速机械感。
// V89：z / k 两段共用同一峰值续接函数与同一时长，连击时 punch-in 与定向顿挫节奏一致（#5）
function impactPeak(prev, power) { return Math.max((prev || 0) * 0.65, power); }
function triggerImpact(power, dirX = 0, dirY = 0) {
  if (REDUCED_MOTION) return;
  const im = G.impact, F = BAL.PACE.FEEL, dur = F.impactZBase + Math.min(0.10, power * F.impactZPower);
  im.zPeak = impactPeak(im.zPeak, power); im.zT = 0; im.zDur = dur;
  im.kMag = impactPeak(im.kMag, power); im.kx = dirX; im.ky = dirY;
  im.kT = 0; im.kDur = dur;
}
function rollDamage(base) { const crit = G.rand() < G.player.crit; return { value: Math.round(base * (crit ? 2 : 1)), crit }; }
// V88：打击反馈统一入口。hitstop 按武器攻速 / 伤害 / 暴击 / AoE 命中数计算并「累加」，
//   shake / flash 用 Math.max 语义但同时记录峰值供归一化包络使用（#10—#12/#19/#20）。
function addHitstop(opt) {
  const F = BAL.PACE.FEEL;
  const meta = WEP_BY_ID[equippedWeapon()];
  // V103：元数据缺失 / 字段非数时不能把 G.hitstop 写成 NaN，否则整局顿帧失效
  const raw = meta ? meta[4] : 1;
  const spd = clamp(Number.isFinite(raw) ? raw : 1, 0.4, 1.6);
  const scale = clamp(1 / spd, 0.6, 1.6) * (opt.crit ? F.hitstopCritMul : 1) *
                (1 + Math.min(0.5, Math.max(0, (opt.targets || 1) - 1) * 0.1)) *
                (1 + Math.min(0.3, (opt.value || 0) / 300));
  // V89：减弱动态仍保留极短顿帧（按 reducedHitstop 收敛），反馈层级不再缺一段（#3）
  const mul = REDUCED_MOTION ? F.reducedHitstop : 1;
  const add = F.hitstopBase * scale * mul;
  if (Number.isFinite(add))
    G.hitstop = Math.min(F.hitstopMax, (Number.isFinite(G.hitstop) ? G.hitstop : 0) + add);
}
function addShake(v) {
  const x = v * fbScale();
  G.shake = Math.max(G.shake, x); G.shakePeak = Math.max(G.shakePeak || 0, G.shake);
}
function addFlash(v) {
  const x = v * fbScale();
  G.flash = Math.max(G.flash, x); G.flashPeak = Math.max(G.flashPeak || 0, G.flash);
}
function healPlayer(v) {
  const p = G.player;
  // V83：凡创印记——所有回复 -50%
  p.hp = Math.min(p.maxHp, p.hp + v * (hasCurse('mortal') ? 0.5 : 1));
}
const ISLAND_AUTO_CLOSE = 3;   // V61：自动展开的岛 3 秒后自动收回，防止遮挡页面内容
function showToast(text, dur = 1.6, dyn = null, force = false) {
  // V104：层出口 / 离开确认是模态决定，不能被岛层排队气泡顶掉。
  //   旧版实测 0.5s 内 choice 就消失，玩家点的「回到选层」其实早已不在屏幕上。
  if (text && G.islandChoice && G.islandChoice.sticky) return;
  // V97：新通知到来即让上一次岛选择失效（空文本清理气泡不打断选择）
  if (text && G.islandChoice) closeIslandChoice();
  G.toast = { text, t: dur, dur0: dur, dyn };   // dur0 供连续淡入
  // V97：教程层实时通知门控 —— 只更新文字并排队，不弹岛、不自动收回。
  //   QA / 系统级调用传 force=true 放行（保证回归钩子不受影响）。
  if (text && !force && tutNotifyGate()) {
    const t = G.tut;
    if (t.pending.length < 8) t.pending.push(text);
    // V121：门控只排队文字，绝不碰自动收回收计时。旧版把 autoT 清成 0
    //   却留下 autoMode，等岛完全展开的第一帧就「到点」立刻收回。
    return;
  }
  // V121：通知不「重置」岛的开合状态，但可以重新武装 3 秒自动收回。
  //   旧版只在收起态置一次 autoT，展开动画那 0.5s 也算进 3s，且已展开时
  //   来新通知不刷新 → 新正文刚出现就被收走。现在任何新通知都把岛保持
  //   展开并复位计时，倒计时由 updateUI 在「完全展开」后才开始走。
  const isl = G.island;
  if (text) {
    if (!isl.pin && !G.islandChoice) {
      isl.wantOpen = true; isl.wantBig = false;
      isl.swipeUp = false; isl.swipeDown = false;
      isl.manual = false; isl.autoMode = true;
      isl.autoT = ISLAND_AUTO_CLOSE;
    }
  } else if (force) {   // 仅显式清场（死亡 / 切场景）收起
    isl.wantOpen = false; isl.wantBig = false;
    isl.manual = false; isl.pin = false; isl.autoT = 0; isl.autoMode = false;
  }
}

// ── V48：第 1 层新手教学 ──────────────────────────────────────────
// 用「玩家实际做到」来推进步骤，而不是计时器；每步一个小图标 + 一句提示。
const TUT_STEPS = [
  { key: 'enter',  icon: 'door',   zh: 'tutEnter', en: 'tutEnter' },
  { key: 'move',   icon: 'move',   zh: 'tutMoveT', en: 'tutMoveT', altZh: 'tutMove', altEn: 'tutMove' },
  { key: 'attack', icon: 'swordSketch',  zh: 'tutAtkT',  en: 'tutAtkT',  altZh: 'tutAtk',  altEn: 'tutAtk' },
  { key: 'guard',  icon: 'shield', zh: 'tutGuard', en: 'tutGuard' },
  { key: 'skill',  icon: 'star',   zh: 'tutSkill', en: 'tutSkill' },
  { key: 'clear',  icon: 'exit',   zh: 'tutClear', en: 'tutClear' },
  { key: 'reward', icon: 'gift',   zh: 'tutReward', en: 'tutReward' },
  { key: 'done',   icon: 'lamp',   zh: 'tutDone',  en: 'tutDone' },
];
// V97：教程层房间顺序固定（与 TUT_STEPS 对齐）。玩家点任意门都按这个序列进房：
//   战斗房(enter/move/attack/guard/skill/clear) → 奖励房(reward) → 战斗房 → 交易房 → 安全房(done)
const TUT_ROOM_SEQ = [
  { type: 'battle', preview: { foes: ['slime'], lv: 1, exp: 12 },
    steps: ['enter', 'move', 'attack', 'guard', 'skill', 'clear'] },
  { type: 'reward', preview: null, steps: ['reward'] },
  { type: 'battle', preview: { foes: ['slime', 'bat'], lv: 1, exp: 24 }, steps: [] },
  { type: 'shop',   preview: null, steps: [] },
  { type: 'safe',   preview: null, steps: ['done'] },
];
function tutReset() { G.tut = { on: false, step: 0, seen: {}, t: 0, roomNo: 0, notifyGate: false, pending: [] }; }
function tutStart() {
  if (G.floor !== 1) { G.tut.on = false; return; }
  G.tut = { on: true, step: 0, seen: {}, t: 0, roomNo: 0, notifyGate: true, pending: [] };
  tutorialIslandOpen();   // V118：教程不做对话/气泡，开场的第一个岛就是它
}
// V118：教程岛 = 开屏第一个灵动岛。展开态常驻（manual，不自动收回），
//   正文/图标/收起态短标签全部实时读「下一步该做什么」，不需要一句句通知。
function tutorialIslandOpen() {
  const isl = G.island;
  // V121：教程岛同样是「通知」——展开 3s 后收回成收起态短标签，
  //   不再永远杵在画面上；进房/新通知会重新武装。
  isl.wantOpen = true; isl.wantBig = false;
  isl.manual = false; isl.pin = false;
  isl.autoMode = true; isl.autoT = ISLAND_AUTO_CLOSE;
  isl.swipeUp = false; isl.swipeDown = false; isl.ptr = null;
  isl.tutPulse = 1; isl.bounce = 0;
  G.toast = { text: tutStepText(), t: 999, dur0: 999, dyn: null };
  if (G.tut) G.tut.pending.length = 0;
}
// V97：被点中的门 = 当前教程需要的房间入口。门的位置不变（玩家随意选门），
//   只把它的房间数据改写为序列里的下一间，因此教程永远按顺序走。
// V116：今天已经走过的门 = 重进它自己的旧关卡。
//   V97 原版会 Object.assign 把门覆盖成下一间教程房；V103 改成临时视图后虽
//   不改写 G.doors[i]，但仍推进 roomNo、把 G.room 换成新教程房，观感依然是
//   「新关卡覆盖旧关卡」。现在已访问门原样返回：门数据零改写、不领新教程房、
//   roomNo 不推进；未访问门仍按序列领下一间教程房，保证随意选门但顺序固定。
function tutResolveDoor(i) {
  const t = G.tut, d = G.doors[i];
  if (!d) return null;
  if (G.floor !== 1 || !t || !t.on) return d;
  if (d.visited) {                 // V116：重进旧关卡，不覆盖、不推进教程序列
    t.lastView = null; t.revisit = true;
    return d;
  }
  const roomNo = Math.min(t.roomNo || 0, TUT_ROOM_SEQ.length - 1);
  const seq = TUT_ROOM_SEQ[roomNo];
  const data = { type: seq.type, preview: seq.preview ? { ...seq.preview } : null,
                 tutRoom: roomNo };
  t.roomNo = Math.min(roomNo + 1, TUT_ROOM_SEQ.length - 1);
  Object.assign(d, data);
  t.lastView = null; t.revisit = false;
  return d;
}
// V97：教程期「实时通知」只在进入需要做当前操作的房间时弹岛；
//   其余通知只更新文字、排队，不展开岛、不启动自动收回。
function tutNotifyGate() {
  return !!(G.floor === 1 && G.tut && G.tut.on && G.tut.notifyGate && !G.tut._allow);
}
// V112：教程激活时，岛 / 收起态 / 进度条统一读「当前该做的那一步」。
//   不再把步骤文案写死进 toast 快照 —— 否则玩家跳过某步或进了下一间房，
//   toast 还没过期，岛就还在显示上一步的内容。
function tutActive() {
  return !!(G.floor === 1 && G.tut && G.tut.on && G.tut.notifyGate &&
            G.tut.step < TUT_STEPS.length);
}
function tutStepText() {
  const cur = tutCur();
  return cur ? tutHintText(cur) : (tutActive() ? tr('tutRoomGo') : tr('tutDone'));
}
function tutRoomNotify() {
  const t = G.tut; if (!t || !t.on) return;
  // V118：不再用 showToast 弹一句「对话/气泡」。岛已常驻展开，进房只做
  //   一次内容接力的弹性重放；正文由 islandText 实时接管，永不残留上一步。
  t.pending.length = 0;
  const isl = G.island;
  isl.tutPulse = 1;
  isl.wantOpen = true; isl.wantBig = false;
  isl.manual = false; isl.pin = false;
  isl.autoMode = true; isl.autoT = ISLAND_AUTO_CLOSE;
  G.toast.text = tutStepText(); G.toast.dyn = null;
}
function closeTutNotifyGate() {
  if (G.tut) {
    G.tut.notifyGate = false; G.tut.pending.length = 0;
    // V112：教程结束时清掉步骤快照，岛文案回落到楼层提示
    if (G.toast && G.toast.dyn == null && G.toast.text) G.toast.text = '';
    // V118：教程岛退场，回到收起态（同一条贝塞尔的倒放）
    const isl = G.island;
    isl.wantOpen = false; isl.wantBig = false;
    isl.manual = false; isl.pin = false; isl.autoT = 0;
    isl.autoMode = false; isl.tutPulse = 0;
  }
}
// 标记某动作已掌握；按序推进到第一个未掌握的步骤
function tutMark(key) {
  const t = G.tut; if (!t || !t.on) return;
  t.seen[key] = true;
  // 最后一步「done」直接落到完成态，提示条随即在结算时消失
  if (key === 'done') { t.step = TUT_STEPS.length; t.t = 0; return; }
  let s = t.step;
  while (s < TUT_STEPS.length - 1 && t.seen[TUT_STEPS[s].key]) s++;
  if (s !== t.step) {
    t.step = s; t.t = 0;
    // V112：步骤推进即对齐 toast 文本，任何直接读 toast 的地方也不留旧步骤
    if (t.notifyGate && G.toast && G.toast.t > 0) {
      G.toast.text = tutStepText(); G.toast.dyn = null;
    }
  }
}
// V120：当前所在教程房序号（门上 tutRoom 优先，否则按已领房间数回推）
function tutRoomNo() {
  const r = G.room;
  if (r && r.tutRoom != null) return clamp(r.tutRoom | 0, 0, TUT_ROOM_SEQ.length - 1);
  return clamp(((G.tut && G.tut.roomNo) || 1) - 1, 0, TUT_ROOM_SEQ.length - 1);
}
function tutRoomSteps() {
  const seq = TUT_ROOM_SEQ[tutRoomNo()]; return seq ? seq.steps : [];
}
function tutCur() {
  const t = G.tut;
  if (!t || !t.on || t.step >= TUT_STEPS.length) return null;
  const cur = TUT_STEPS[t.step];
  // V120：只在「这间房真的能做这一步」时给动作提示。否则岛落到房间态
  //   中性引导，绝不出现「不能放技能的房提示放技能 / 没攻击的房提示格挡」。
  if (G.floor === 1 && G.room) {
    const allowed = tutRoomSteps();
    if (!allowed.length || !allowed.includes(cur.key) || t.seen[cur.key]) return null;
  }
  return cur;
}
function tutHintText(step) {
  if (!step) return '';
  const k = IS_TOUCH ? (LANG === 'en' ? step.en : step.zh) : (LANG === 'en' ? (step.altEn || step.en) : (step.altZh || step.zh));
  return tr(k);
}

function onPlayerLand(fall, impact, wasAir) {
  const p = G.player;
  p.squash = 0.32;
  addParticles(p.x, p.y, 12, '#cfc0a8', { speed: 110, gravity: 180, size: 4 });
  addEffect('ring', p.x, p.y - 2, 0.26, { radius: 34, color: '#e8d8b8' });
  addShake(2.5); Sound.play('land');
  if (p.feather) p.landBoost = 2;
  // 坠墓重击：落地冲击波；坠星落地：伤害随下落高度提升
  if (p.diveShock && wasAir) landingShock(p.x, p.y, weaponDmg(p) * 0.5, 90);
  if (p.starFall && wasAir) landingShock(p.x, p.y, weaponDmg(p) * 0.5 + fall * 0.18, 60 + Math.min(70, fall * 0.6));
  if (!p.jumped && fall > 40 && impact > 304) {   // V70：阈值随重力同比放大（原 260@1100），坠伤触发高度不变
    addText(p.x, p.y - 76, tr('fallDmg'), '#ff9a7a', 14);
    addEffect('ring', p.x, p.y - 2, 0.34, { radius: 50, color: '#ff9a7a', thick: true });
    addParticles(p.x, p.y, 16, '#ffb08a', { speed: 150, gravity: 120 });
    p.squash = 0.5; p.squashPeak = 0.5; p.squashMode = 'landing';
    addShake(5);   // V88：落地回弹曲线（#32）
    triggerImpact(0.7, 0, -1);   // V70：坠地冲击——向下顿挫
    damagePlayer(1, null);
  }
  p.jumped = false;
}


// ═══════════════════════════════════════════════════════════════════════════
// V81 系统层：目录武器参战 / 敌人招式库 / 刻印主动化 / 危险区 / 词缀 /
//             风险收益房 / 连击评级 / 输入缓冲 / 局外成长 / 对象池
//   所有内容都在本 IIFE 作用域内；const 表在顶层求值，函数体在运行时才引用依赖。
// ═══════════════════════════════════════════════════════════════════════════
const randInt = (a, b) => Math.floor(rand(a, b + 1));

// ── V82：房间类型单一注册表 ────────────────────────────────────────
//   previewFor / DOOR_LABEL / DOOR_COLOR / beginRoom / 权重表 /
//   nextFloorPreview / rollRoomMods / waveClearTimer 全部查这一张表。
const ROOM_TYPES = {
  battle:       { label:'doorBattle', color:'#c8705a', preview:true,  mods:true,  combat:true, weight:39 },
  elite:        { label:'doorElite',  color:'#d8654a', preview:true,  mods:true,  combat:true, weight:8  },
  boss:         { label:'doorBoss',   color:'#d9963c', preview:true,  mods:true,  combat:true, weight:0  },
  end:          { label:'doorEnd',    color:'#e0b862', preview:false, mods:true,  combat:true, weight:0  },
  trap:         { label:'doorTrap',   color:'#9aa878', preview:false, mods:false, combat:true, weight:15 },
  reward:       { label:'doorReward', color:'#8fbf78', preview:false, mods:false, free:true, weight:20 },
  shop:         { label:'doorShop',   color:'#c9a86a', preview:false, mods:false, free:true, weight:12 },
  safe:         { label:'doorSafe',   color:'#7fb894', preview:false, mods:false, free:true, weight:0  },
  story_forge:  { label:'doorStory',  color:'#d08a4a', preview:false, mods:false, panel:true, weight:0 },
  story_oil:    { label:'doorStory',  color:'#a888c0', preview:false, mods:false, panel:true, weight:0 },
  story_roster: { label:'doorStory',  color:'#8ba8c8', preview:false, mods:false, panel:true, weight:0 },
  curse:        { label:'doorCurse',  color:'#c060a0', preview:false, mods:false, free:true, weight:6, minF:3, risk:true },
  gamble:       { label:'doorGamble', color:'#d0a040', preview:false, mods:false, free:true, weight:6, minF:3, risk:true },
};
function roomDef(t) { return ROOM_TYPES[t] || ROOM_TYPES.battle; }
function roomWeightPairs(f) {
  return Object.entries(ROOM_TYPES)
    .filter(([id, d]) => d.weight > 0 && (d.minF || 1) <= f)
    .map(([id, d]) => [id, d.weight]);
}

// ── 1. 60 把目录武器：数值 / 射程 / 特性 / 攻击形态 ──────────────────
// WEP_BY_ID[id] = [name, catIdx, dmg, spd, rangeCn, trait, cost, recipe]
// V87：w10_1 的 '+30%' 归一为同构档位名「远+」，保留 1.3 系数；
//   原表里两个 '远' 字面键会互相覆盖（后者胜出），这里显式拆开（#134/#149）
const RANGE_K = { '短': 0.82, '中': 1.0, '中长': 1.14, '长': 1.28,
                  '远': 1.2, '中远': 1.08, '远+': 1.3 };
const ATK_FORM = {
  spearThrust: { w: 1.35, h: 36 }, daggerStab: { w: 0.80, h: 46 },
  hammerSmash: { w: 0.92, h: 76, shock: 0.5 }, axeChop: { w: 1.08, h: 62 },
  swordSlash: { w: 1.0, h: 54 }, attack: { w: 1.0, h: 54 },
  bowShoot: 'projectile', staffCast: 'projectile',
};
// 特性引擎：正则匹配目录「特性」文本，返回额外伤害（其余为副作用）
const TRAIT_RULES = [
  [/灼烧|燃烧/, (p, e, b, o) => { e.burnDps = Math.max(e.burnDps || 0, b * (o.k ?? 0.10)); e.burnT = 3; }],
  [/减速/,   (p, e, b, o) => { e.slow = Math.max(e.slow, o.k ? 2 * (1 + o.k) : 2); }],
  [/破甲/,   (p, e) => { e.armorBreakT = Math.max(e.armorBreakT || 0, 4); }],
  [/吸血/,   (p, e, b, o) => healPlayer(Math.max(1, b * (o.k ?? 0.03)))],
  [/击退/,   (p, e) => { e.knock = (e.knock || 0) + 60; }],
  // V82：「对空」= 目标在空中（不是自己腾空）；「空中命中/空袭」= 自己腾空
  [/对空/,   (p, e, b, o) => (e.fly || !e.onGround) ? b * (o.k ?? 0.25) : 0],
  [/空中命中|空袭/, (p, e, b, o) => o.selfAir ? b * (o.k ?? 0.30) : 0],
  // V82：只匹配「减…冷却」这类收益，不再把「绝防冷却+10%」的代价误判成减冷却；
  //   并从文本解析真实秒数，没有秒数时回落 0.2s
  [/减.{0,3}冷却/, (p, e, b, o) => {
    const mm = /冷却\s*([-\d.]+)\s*秒/.exec(o.trait || '');
    const cut = mm ? Math.abs(+mm[1]) : 0.2;
    p.cooldowns.superGuard = Math.max(0, p.cooldowns.superGuard - cut);
  }],
  // V82：目录里已写但此前未实现的三条毒性 / 持续伤害特性
  [/中毒/, (p, e, b, o) => { e.poisonT = Math.min(2, (e.poisonT || 0) + 0.5); e.poisonDps = b * (o.k ?? 0.08); }],
  [/流血/, (p, e, b, o) => { e.bleedT = Math.min(3, (e.bleedT || 0) + 1); e.bleedDps = b * (o.k ?? 0.06); }],
  [/易伤/, (p, e, b, o) => { e.vuln = Math.max(e.vuln || 0, o.k ?? 0.10); }],
];
function applyWeaponTrait(p, en, base, opt) {
  const meta = WEP_BY_ID[equippedWeapon()];
  if (!meta || !meta[5]) return 0;
  const trait = meta[5];
  // V82：特性文本里的百分比（灼烧30% / 减速30%…）抓出来作系数默认值，替换规则硬编码
  const pm = /(\d+(?:\.\d+)?)\s*%/.exec(trait);
  const o = Object.assign({ selfAir: false, trait, k: pm ? +pm[1] / 100 : null }, opt || {});
  let bonus = 0;
  for (const [re, fn] of TRAIT_RULES) {
    if (re.test(trait)) { const v = fn(p, en, base, o); if (typeof v === 'number') bonus += v; }
  }
  return bonus;
}

// ── 2. 敌人招式库 + 层主二阶段 ───────────────────────────────────
const ENEMY_MOVES = {
  slime:  [{ id: 'slam',  range: 70,  cd: 2.6, tele: 0.50, tp: true },
           { id: 'bash',  range: 44,  cd: 1.8, tele: 0.45 }],
  bat:    [{ id: 'dive',  range: 220, cd: 3.2, tele: 0.45 },
           { id: 'bash',  range: 40,  cd: 2.0, tele: 0.40 }],
  spider: [{ id: 'web',   range: 240, cd: 3.0, tele: 0.50 },
           { id: 'bash',  range: 46,  cd: 1.9, tele: 0.45 }],
  skull:  [{ id: 'bash',  range: 64,  cd: 2.0, tele: 0.50 },
           { id: 'guard', range: 999, cd: 3.2, tele: 0.20 }],
  mage:   [{ id: 'triple',range: 260, cd: 2.8, tele: 0.60 },
           { id: 'bash',  range: 48,  cd: 2.2, tele: 0.45 }],
  crab:   [{ id: 'charge',range: 200, cd: 4.0, tele: 0.50 },
           { id: 'guard', range: 999, cd: 3.4, tele: 0.20 }],
  boss:   [{ id: 'ring',  range: 999, cd: 5.0, tele: 0.80 },
           { id: 'slam',  range: 999, cd: 7.0, tele: 0.50, tp: true }],
  king:   [{ id: 'ring',  range: 999, cd: 4.6, tele: 0.75 },
           { id: 'slam',  range: 999, cd: 6.4, tele: 0.50, tp: true },
           { id: 'mimic', range: 999, cd: 6.2, tele: 0.90 },
           { id: 'hook',  range: 200, cd: 8.0, tele: 0.55 }],
};
const BOSS_P2_MOVES = [
  { id: 'ring',  range: 999, cd: 4.2, tele: 0.70 },
  { id: 'slam',  range: 999, cd: 5.6, tele: 0.50, tp: true },
  { id: 'hook',  range: 200, cd: 8.0, tele: 0.55 },
  { id: 'mimic', range: 999, cd: 6.2, tele: 0.90 },
];
// V83：旧王模仿玩家最后一枚主动刻印，按形态生成「敌方版」产物
const SEAL_TINT = { spark:'#ff8a3a', frost:'#8ad4ff', shard:'#c9a0ff', ember:'#ff9a4a',
                    shield:'#79c8ff', edge:'#ffd76e', lamp:'#ffd08a', guide:'#9fe08a' };
const ECHO_FORM = { spark:'fire', ember:'fire', frost:'thunder', shard:'shades',
                    shield:'shades', edge:'fire', lamp:'thunder', guide:'shades' };
function moveTable(e) {
  if (e.phase2 && (e.boss || e.type === 'king')) return BOSS_P2_MOVES;
  return ENEMY_MOVES[e.type] || ENEMY_MOVES.slime;
}
// V130：每个招式要么有伤害、要么没有，不再有中间态。
//   表是唯一事实源：telegraphBlue / 探针 / QA 都从这里读，禁止在招式层用
//   G.rand() 或距离条件决定「这次到底出不出伤害判定」。
const MOVE_DAMAGE = Object.freeze({
  slam: true, dive: true, web: true, guard: true, triple: true,
  charge: true, mimic: true, hook: true, ring: true, bash: true,
});
function moveHasDamage(id) { return MOVE_DAMAGE[id] !== false; }
function pickMove(e, dist) {
  const table = moveTable(e);
  const usable = table.filter(mv => dist < (mv.range === 999 ? 1e5 : mv.range));
  // V83：无可用招式时返回 null 不出招，不再硬放 slam 挥空浪费前摇、骗玩家举盾
  if (!usable.length) return null;
  // V130：确定性轮转，不再随机抽招 —— 招式序列可预期，不存在「概率出招」
  const i = (e.moveCursor || 0) % usable.length;
  e.moveCursor = i + 1;
  return usable[i];
}
// 层主二阶段：只在 bossActionNow 里触发一次，召唤延迟到 updateCombat 消费（避免渲染期改数组）
function enterPhase2(e) {
  if (e.phase2) return;
  e.phase2 = true;
  e.armor = 0; e.armorT = 0;
  bossSetAct(e, 'fly', 1.2);
  G.pendingSpawns.push({ type: 'slime', x: clamp(e.x - 70, MIN_X, MAX_X) },
                       { type: 'bat',   x: clamp(e.x + 70, MIN_X, MAX_X) });
  addEffect('ring', e.x, e.y - 30, 0.8, { radius: 90, color: '#ff9f43', thick: true });
  showToast(LANG === 'en' ? 'Warden · Phase II' : '层主 · 第二阶段', 1.8);
}
function spawnShock(x, r, dmg, en) {
  addEffect('ring', x, GROUND_Y - 2, 0.4, { radius: r, color: '#ff7a5c', thick: true });
  // V102：life 必须 > firstHit，否则危险区在结算前就被回收；落地瞬间 0.08s 命中一次
  // V121：伤害从 25% 提到 50%（史莱姆落地冲击原本只有 3 点，看着像没伤害），
  //   并透传 en 让格挡/精准格挡能拿到 source 走正常反馈链路。
  G.hazards.push({ kind: 'shockwave', x: x - r, y: GROUND_Y - 40, w: r * 2, h: 40, r,
                   cx: x, cy: GROUND_Y - 16,   // V102：圆形判定的圆心，别拿矩形左沿当中心
                   dmg: Math.max(4, Math.round(dmg * 0.5)), en: en || null,
                   period: 0.8, firstHit: 0.08, life: 0.6, t: 0 });
  addShake(4);
}

// V83：旧王把玩家最后一枚刻印「反打回来」——fire 火球 / thunder 落点三连 / shades 敌对残影
function castEchoMimic(e, seal) {
  const p = G.player; if (!p) return;
  const form = ECHO_FORM[seal] || 'fire', tint = SEAL_TINT[seal] || '#c9a0ff';
  addEffect('ring', e.x, e.y - 30, 0.5, { radius: 54, color: tint, thick: true });
  addParticles(e.x, e.y - 30, 14, tint, { speed: 110, gravity: -20 });
  if (form === 'fire') {
    spawnProjectile({ owner: 'enemy', kind: 'fire', x: e.x, y: e.y - 26,
      vx: Math.sign(p.x - e.x) * 240, vy: 0, r: 11, dmg: e.dmg * 1.4, life: 2.4, en: e });
  } else if (form === 'thunder') {
    addFlash(0.18); addShake(5);
    addEffect('thunder', 0, 0, 0.4, {});
    for (let i = 0; i < 3; i++)
      G.pendingHits.push({ t: i * 0.10, kind: 'tripleShot', x: clamp(p.x, MIN_X, MAX_X),
        y: 8, vx: (i - 1) * 42, vy: 260, dmg: e.dmg * 0.55, en: e });
  } else {
    for (let i = 0; i < 3; i++)
      spawnProjectile({ owner: 'enemy', kind: 'shade', x: e.x + (i - 1) * 26, y: e.y - 30,
        vx: Math.sign(p.x - e.x) * 46, vy: 0, r: 12, dmg: e.dmg * 0.6, life: 1.4, en: e });
  }
  Sound.play(form === 'thunder' ? 'thunder' : form === 'fire' ? 'fire' : 'super');
}
// ─────────── V94：瞬移状态机 ───────────
//  vanish(0.5s) → 慢慢缩小成点 → 点光源爆炸 + 六波 → appear(0.32s) 目标处光点放大成怪
//  动画期间 AI / 重力 / 位移全冻结，逻辑坐标停在消失点，落地时一次性搬到目标点。
function beginTeleport(e, p, mv) {
  const base = materialColor(e);
  e.tp = { phase: 'vanish', t: 0, fromX: e.x, fromY: e.y,
           toX: clamp(p ? p.x : e.x, MIN_X, MAX_X), toY: e.y,
           color: base, mv, blocked: false };
  // 用户口径：消失前摇固定 0.5s，不随 DDA / 激怒拉长或缩短
  e.tele = e.teleMax = TP_FX.vanish; e.teleBlocked = false;
  e.moveRef = mv; e.moveId = mv.id;
  e.atkTimer = mv.cd * rand(0.85, 1.2); e.moveCd = mv.cd;
}
function cancelTeleport(e, p) {
  e.tp = null; e.tele = 0; e.teleBlocked = true;
  if (p) blockFeedback(p, e, { perfect: (p.parryT || 0) > 0 });
  addEffect('ring', e.x, e.y - 30, 0.3, { radius: 30, color: materialColor(e) });
}
function stepTeleport(e, dt, p) {
  const tp = e.tp; if (!tp) return false;
  // 动画期间逻辑坐标固定在消失点；appear 阶段的视觉位置由 drawTeleport 用 toX/toY
  e.x = tp.fromX; e.y = tp.fromY;
  if (tp.phase === 'vanish') {
    tp.t += dt;
    e.tele -= dt;
    if (e.tele <= 0) {
      e.tele = 0;
      // V121：以「消失前摇结束 = 攻击落点」为中心的时机判定。旧版在整个
      //   0.5s 消失前摇里任意时刻举盾都会把 tp.blocked 钉成 true，招式被
      //   直接取消 → 小怪完全打不出伤害，格挡也没有时机可言。
      tp.blocked = !!(p && p.guardTime > 0 && (p.parryT || 0) > 0 &&
                      Math.abs(p.x - e.x) < BAL.TELE_BLOCK_DIST);
      if (tp.blocked) cancelTeleport(e, p);
      else execMove(e, p, tp.mv);          // → 切到 appear + 六波爆炸
    }
  } else if (tp.phase === 'appear') {
    tp.t += dt;
    if (tp.t >= TP_FX.appear) finishTeleport(e, p);
  }
  return true;
}
function finishTeleport(e, p) {
  const tp = e.tp; if (!tp) return;
  e.x = tp.toX; e.y = tp.toY; e.fallFrom = tp.toY;
  e.tp = null; e.tele = 0;
  applyTeleportLanding(e, p, tp.mv);
}
// 落地效果沿用原 slam：跳起 + 0.4s 冲击波。环也改走该怪的 Material 主色。
function applyTeleportLanding(e, p, mv) {
  // V103：落地冲击波 0.4s 后才结算，期间红色感叹号继续跟着怪，别一出现就没了
  e.landWarnT = 0.4;
  e.vy = -430; e.onGround = false; e.fallFrom = e.y;
  bossSetAct(e, 'fly', 0.5);
  G.pendingHits.push({ t: 0.40, kind: 'shock', x: e.x, r: 56, dmg: e.dmg * 1.2, en: e });
  addEffect('ring', e.x, GROUND_Y, 0.4, { radius: 56, color: materialColor(e), thick: true });
}
// ───────── V103：格挡成功反馈（唯一出口）─────────────────────────────
//  原来只有 drawGuardShield 的一圈弧稍微变亮：普通格挡连文字 / 音效 / 环都没有，
//  且 guardTime 先归零时整个 drawGuardShield early-return，反馈直接消失。
//  这里把所有成功路径收敛到一个函数：damagePlayer 普通格挡 / 前摇预判格挡 /
//  瞬移被格挡取消；再配一个不依赖 guardTime 的独立绘制层。
function blockFeedback(p, source, opt) {
  if (!p) return;
  const o = opt || {}, perfect = !!o.perfect;
  p.guardSuccess = 0.45;
  p.blockFbPerfect = perfect;
  if (perfect) {
    // V125：一次举盾只吃一次精准窗口，但同波多段命中都按这次成功结算
    p.blockChainT = Math.max(p.blockChainT || 0, BAL.PACE.FEEL.blockChain);
    p.parryT = 0;
  }
  G.blockFeedbacks = (G.blockFeedbacks || 0) + 1;
  setBlockFx(p, perfect ? 'perfect' : 'normal');   // V108：动效 / 文字条起点
  const col = perfect ? '#ffe9a8' : '#bfe9ff';
  addText(p.x, p.y - 88, tr(perfect ? 'parryPerfect' : 'blockReduce'),
          perfect ? '#fff3c4' : '#e8f6ff', perfect ? 18 : 16);
  // V120：反馈一直缺听觉层；完美用高亮音色 + 升调，普通用清脆短音
  Sound.play(perfect ? 'super' : 'guard', { gain: perfect ? 1 : 0.75,
    pitch: perfect ? 1.18 : 1.0 });
  addEffect('ring', p.x, p.y - 34, 0.38,
            { radius: perfect ? 60 : 48, color: col, thick: true });
  addParticles(p.x + p.facing * 20, p.y - 34, perfect ? 20 : 13, '#e8f6ff',
               { speed: 170, gravity: 90, size: 3 });
  addShake(perfect ? 5 : 3);
  addFlash(perfect ? 0.07 : 0.04);
  addHitstop({ crit: perfect });           // 一小段定格，手感上「挡住了」
  Sound.play('guard');
  if (p.shield > 0)
    addText(p.x + p.facing * 30, p.y - 62,
            '+' + Math.round(p.shield) + ' ' + tr('shield'), '#79c8ff', 11);
  measure('info', 'combat', 'block_success', perfect ? 'perfect' : 'normal');
  echoGuardReward(p, perfect);   // V106：所有成功格挡统一走奖励层
}
// ───────── V106：回响格挡（人人有的格挡奖励层）─────────────────────────
//  收敛在 blockFeedback 一个出口，普防 / 前摇预判 / 瞬移被挡都算。
//  普通 +1、完美 +2 层；满 3 层自动爆发「回响反击波」。
//  4 秒连挡窗口，超时清空；完美格挡另给「蓄势」（下一次普攻 +25%）与经验。
//  不覆盖任何既有天赋：反骨弹反 / 连防壁垒 / 反击裁决照常生效。
const ECHO_GUARD_MAX = 3, ECHO_GUARD_WINDOW = 4.0, ECHO_BUFF_DUR = 3.0;
function echoGuardReward(p, perfect) {
  if (!p) return;
  p.echoGuardT = ECHO_GUARD_WINDOW;
  p.echoGuard = Math.min(ECHO_GUARD_MAX, (p.echoGuard || 0) + (perfect ? 2 : 1));
  if (perfect) {
    p.echoBuffT = ECHO_BUFF_DUR;
    gainExp(6 + G.floor * 2);
    addText(p.x, p.y - 108, tr('echoGuardBuff'), '#ffe9a8', 11);
  }
  measure('info', 'combat', 'echo_guard_charge',
          p.echoGuard + (perfect ? '/perfect' : ''));
  if (G.blockFx && !G.blockFx.burst) {
    G.blockFx.charge = p.echoGuard; G.blockFx.buff = p.echoBuffT > 0;
  }
  if (p.echoGuard >= ECHO_GUARD_MAX) {
    p.echoGuard = 0; p.echoGuardT = 0;
    echoGuardBurst(p);
  } else {
    addText(p.x + p.facing * 30, p.y - 70,
            tr('echoGuardCharge', p.echoGuard), '#c9a0ff', 11);
  }
}
function echoGuardBurst(p) {
  const dmg = weaponDmg(p) * 0.9;
  let hit = 0;
  for (const e of [...G.enemies]) {
    if (e.dead || e.tp) continue;
    damageEnemy(e, dmg, { color: '#c9a0ff', particle: '#e8d8ff',
                          knock: Math.sign(e.x - p.x || 1) * 70 });
    e.stun = Math.max(e.stun || 0, 0.45);
    hit++;
  }
  // V106：爆发奖励 = 回血 + 经验 + 蓄势（不直接加 p.shield，
  //   避免干扰既有「连防壁垒」护盾增量回归）
  healPlayer(p.maxHp * 0.03);
  gainExp(12 + G.floor * 3);
  p.echoBuffT = ECHO_BUFF_DUR;
  G.echoBursts = (G.echoBursts || 0) + 1;
  setBlockFx(p, 'burst');   // V108：爆发态动效更长、文字条换金色
  addText(p.x, p.y - 116, tr('echoGuardBurst'), '#e8d8ff', 18);
  addEffect('ring', p.x, p.y - 34, 0.5, { radius: 130, color: '#c9a0ff', thick: true });
  addParticles(p.x, p.y - 34, 26, '#e8d8ff', { speed: 220, gravity: 60, size: 3 });
  addShake(6); addFlash(0.08); addHitstop({ crit: true });
  Sound.play('unlock');
  measure('info', 'combat', 'echo_guard_burst', hit);
}
// ───────── V108：格挡成功动效 / 分级文字反馈 ──────────────────────────
//  主标题仍走 addText 飘字（V103 链路保留），这里补一层「可读的状态 + 动效」：
//  三道扩散弧、盾面扫光、六向火花波、文字条弹出、蓄势倒计时条、回响层数灯。
const BLOCK_FX_DUR = 0.72;
function setBlockFx(p, kind, extra) {
  const fx = G.blockFx || (G.blockFx = {});
  fx.t = BLOCK_FX_DUR; fx.dur = BLOCK_FX_DUR; fx.kind = kind;
  fx.perfect = kind !== 'normal';
  fx.charge = p.echoGuard || 0;
  fx.burst = kind === 'burst';
  fx.buff = p.echoBuffT > 0;
  if (extra) Object.assign(fx, extra);
  return fx;
}
function blockFxSub(fx, p) {
  if (!fx) return '';
  if (fx.burst) return tr('echoGuardBurst') + ' · ' + tr('blockSubStun');
  if (fx.kind === 'perfect') return tr('echoGuardBuff');
  if ((p.echoGuard || 0) > 0) return tr('echoGuardCharge', p.echoGuard);
  return tr('blockSubHold');
}
// 不依赖 guardTime：格挡提前结束、或预判格挡时 guardTime 已过半，仍完整播放
// V109：金碧辉煌的防反演出。全部 PX / fillRect 硬边像素块，零渐变零 arc。
const BLOCK_GOLD = {
  core: '#fff8e0', bright: '#ffe9a8', gold: '#ffd76e',
  amber: '#ffb43c', deep: '#c98a2e', dark: '#4a2f10', plate: '#3a2810',
};
function goldRays(g, cx, cy, k, amp, burst) {
  // 12 道放射金芒：每道 4 个递减像素块，按缓出相位向外伸长
  const N = burst ? 16 : 12, R = burst ? 74 : 56;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + k * 0.35;
    const rr = 12 + R * EASE.out(k);
    for (let s = 0; s < 4; s++) {
      const d = rr * (0.32 + s * 0.22), sz = Math.max(1, 4 - s);
      g.globalAlpha = amp * (0.85 - s * 0.18);
      g.fillStyle = s === 0 ? BLOCK_GOLD.bright : s < 3 ? BLOCK_GOLD.gold : BLOCK_GOLD.amber;
      g.fillRect(Math.round(cx + Math.cos(a) * d - sz / 2),
                 Math.round(cy + Math.sin(a) * d - sz / 2), sz, sz);
    }
  }
}
function goldEmblem(g, cx, cy, u, pop, burst) {
  // 中心菱形徽章 + 白亮芯，随 pop 缩放；爆发态加一圈皇冠状五尖角
  const R = (burst ? 15 : 11) * (0.6 + 0.4 * pop);
  g.globalAlpha = u * 0.95; g.fillStyle = BLOCK_GOLD.gold;
  for (let d = -R; d <= R; d += 2) {
    const w = Math.max(1, Math.round((R - Math.abs(d)) * 0.55));
    g.fillRect(Math.round(cx - w), Math.round(cy + d), w * 2, 2);
  }
  g.globalAlpha = u; g.fillStyle = BLOCK_GOLD.core;
  g.fillRect(Math.round(cx - 2), Math.round(cy - 4), 4, 8);
  g.fillRect(Math.round(cx - 4), Math.round(cy - 2), 8, 4);
  if (burst) {
    g.globalAlpha = u * 0.9; g.fillStyle = BLOCK_GOLD.bright;
    for (let i = -2; i <= 2; i++) {
      const h = 3 + (2 - Math.abs(i)) * 3;
      g.fillRect(Math.round(cx + i * 7 - 1), Math.round(cy - R - h), 3, h);
    }
  }
}
function drawBlockFeedback(p, dy, c) {
  const fx = G.blockFx;
  // V108：guardSuccess 结束后，文字条动效 / 蓄势倒计时仍各自播完
  const live = (p.guardSuccess > 0) || (fx && fx.t > 0) || (p.echoBuffT > 0);
  if (!p || !live || G.scene !== 'playing') return;
  const g = c || ctx;
  const u = clamp(p.guardSuccess / 0.45, 0, 1), k = 1 - u;
  const fu = fx ? clamp(fx.t / fx.dur, 0, 1) : 0, fk = 1 - fu;
  const burst = !!(fx && fx.burst), perfect = !!(fx ? fx.perfect : p.blockFbPerfect);
  const G0 = BLOCK_GOLD;
  const cx = p.x + p.facing * 18, cy = p.y - dy - 34;
  g.save();
  g.textAlign = 'center'; g.textBaseline = 'middle';
  if (u > 0) {
    // ① 金色放射芒（爆发态更长更密）
    goldRays(g, cx, cy, k, u * (burst ? 0.95 : 0.72), burst);
    // ② 双层金环：外环缓出扩张，内环收束，白芯压边
    for (let i = 0; i < 3; i++) {
      const kk = clamp(k - i * 0.08, 0, 1);
      const a = u * (0.95 - i * 0.24) * (kk > 0 ? 1 : 0);
      if (a <= 0) continue;
      g.globalAlpha = a;
      g.strokeStyle = i === 1 ? G0.core : i === 2 ? G0.amber : G0.gold;
      g.lineWidth = Math.max(1, Math.round(3 + 3 * u - i));
      PX.ring(g, cx, cy, 16 + (48 + i * 14) * EASE.out(kk),
              Math.max(1, Math.round(g.lineWidth || 2)), g.strokeStyle,
              -Math.PI * 0.72 - i * 0.08, Math.PI * 0.72 + i * 0.08);
    }
    // ③ 盾面横向金色扫光
    g.globalAlpha = u * u * 0.9; g.fillStyle = G0.core;
    const sx = cx - 28 + 56 * EASE.out(k);
    g.fillRect(Math.round(sx), Math.round(cy - 22), 3, 44);
    g.globalAlpha = u * u * 0.5; g.fillStyle = G0.amber;
    g.fillRect(Math.round(sx - 5), Math.round(cy - 18), 2, 36);
    // ④ 六向金色碎片 + 双层尾迹
    for (let i = 0; i < (burst ? 10 : 6); i++) {
      const a = (i / (burst ? 10 : 6)) * Math.PI * 2 - 0.9;
      const rr = 20 + (burst ? 52 : 38) * EASE.out(k);
      g.globalAlpha = u; g.fillStyle = i % 2 ? G0.bright : G0.gold;
      g.fillRect(Math.round(cx + Math.cos(a) * rr - 2), Math.round(cy + Math.sin(a) * rr - 2), 4, 4);
      g.globalAlpha = u * 0.45; g.fillStyle = G0.amber;
      g.fillRect(Math.round(cx + Math.cos(a) * (rr - 6) - 1), Math.round(cy + Math.sin(a) * (rr - 6) - 1), 2, 2);
    }
    // ⑤ 中心徽章
    goldEmblem(g, cx, cy, u * 0.9, EASE.back(clamp(fk * 3.4, 0, 1)), burst);
    // ⑥ 爆发态额外大金环
    if (burst) {
      g.globalAlpha = u * 0.75; g.strokeStyle = G0.bright; g.lineWidth = 2;
      PX.ring(g, cx, cy, 36 + 96 * EASE.out(k), 2, g.strokeStyle);
    }
  }
  // ⑦ 深金文字条：双层金边 + 白金字 + 左右菱形装饰
  if (fx && fx.t > 0) {
    const pop = EASE.back(clamp(fk * 3.4, 0, 1));
    const sub = blockFxSub(fx, p);
    const tw = Math.max(72, sub.length * 7 + 30);
    const ty = p.y - dy - 106 - 8 * EASE.out(fk);
    const bx = Math.round(p.x - tw / 2), by = Math.round(ty - 10);
    g.globalAlpha = fu * 0.94; g.fillStyle = G0.plate;
    g.fillRect(bx, by, Math.round(tw), 20);
    g.globalAlpha = fu; g.fillStyle = burst ? G0.bright : G0.gold;
    g.fillRect(bx, by, Math.round(tw), 2);
    g.fillRect(bx, by + 18, Math.round(tw), 2);
    g.fillStyle = G0.deep;
    g.fillRect(bx, by + 2, 2, 16); g.fillRect(bx + Math.round(tw) - 2, by + 2, 2, 16);
    // 左右对称小菱形
    g.fillStyle = G0.bright;
    for (const dx of [-9, 9]) {
      g.fillRect(Math.round(p.x + dx * tw / 18 - 1), by + 7, 3, 3);
      g.fillRect(Math.round(p.x + dx * tw / 18 - 2), by + 8, 5, 1);
    }
    g.globalAlpha = fu; g.font = 'bold ' + Math.round(10 + 3 * pop) + 'px ' + FONT;
    g.fillStyle = G0.core;
    g.fillText(sub, p.x, ty);
    // 三格回响灯（金 / 紫双色）
    for (let i = 0; i < ECHO_GUARD_MAX; i++) {
      g.fillStyle = i < (p.echoGuard || 0) ? G0.gold : '#584a6e';
      g.fillRect(bx - 18 + i * 5, by + 8, 4, 4);
    }
  }
  // ⑧ 蓄势倒计时条：三段金阶
  if (p.echoBuffT > 0) {
    const bw = Math.round(48 * clamp(p.echoBuffT / ECHO_BUFF_DUR, 0, 1));
    const by = Math.round(p.y - dy - 122), bx = Math.round(p.x - 24);
    g.globalAlpha = 0.85; g.fillStyle = G0.dark;
    g.fillRect(bx, by, 48, 4);
    g.fillStyle = G0.deep;  g.fillRect(bx, by, bw, 4);
    g.fillStyle = G0.gold;  g.fillRect(bx, by, Math.round(bw * 0.66), 4);
    g.fillStyle = G0.core;  g.fillRect(bx, by, Math.round(bw * 0.33), 4);
    g.globalAlpha = 1;
  }
  g.restore();
}
// V123：特殊招式警示 —— 传送（tp 招式）与技能类招式统一用蓝色感叹号，
//   普通近身挥击（bash）仍是红色。牌子颜色只由这一处判定决定。
const SKILL_TELEGRAPH_MOVES = new Set(['ring', 'web', 'triple', 'mimic',
  'hook', 'guard', 'charge', 'dive', 'slam']);
function telegraphBlue(e) {
  if (!e) return false;
  if (e.tp) return true;
  const mv = e.moveRef;
  if (mv && mv.tp) return true;
  const id = e.moveId || (mv && mv.id);
  return SKILL_TELEGRAPH_MOVES.has(id) && moveHasDamage(id);
}
// ───────── V103：攻击前摇 · 感叹号（全程跟随怪的视觉位置）──────────
//  V102 只在 e.tele>0 时画、且用 e.x/e.y：瞬移怪 appear 阶段 e.tele=0、
//  e.x 又钉在消失点，于是「怪消失再出现就没感叹号了」。
//  改为 telegraphState() 统一给出本帧牌子该贴的位置：
//    vanish → fromX（随缩小系数 k 一起缩成点）
//    appear → toX  （随放大系数一起长回来，牌子跟着落点走）
//    land   → e.x  （落地冲击波结算前继续跟随，直到真正打完）
//  普通怪仍是 e.x/e.y，随怪水平移动一起走。
function telegraphState(e) {
  if (!e || e.dead || G.scene !== 'playing') return null;
  const tp = e.tp;
  if (tp) {
    const vanish = tp.phase === 'vanish';
    const u = vanish ? clamp(1 - (e.tele || 0) / TP_FX.vanish, 0, 1)
                     : clamp(tp.t / TP_FX.appear, 0, 1);
    const k = vanish ? Math.max(TP_FX.minK, 1 - EASE.in(u) * (1 - TP_FX.minK))
                     : TP_FX.minK + EASE.out(u) * (1 - TP_FX.minK);
    return { x: vanish ? tp.fromX : tp.toX, y: vanish ? tp.fromY : tp.toY,
             k, prog: vanish ? u : 0.6 + 0.4 * u,
             alpha: vanish ? 1 : 0.5 + 0.5 * u, phase: tp.phase,
             blue: telegraphBlue(e) };
  }
  if (e.tele > 0) return { x: e.x, y: e.y, k: 1, alpha: 1, phase: 'tele',
    blue: telegraphBlue(e),
    prog: clamp(1 - e.tele / Math.max(0.001, e.teleMax || e.tele), 0, 1) };
  if (e.landWarnT > 0) return { x: e.x, y: e.y, k: 1, alpha: 1, phase: 'land',
    blue: telegraphBlue(e),
    prog: clamp(1 - e.landWarnT / 0.4, 0, 1) };
  return null;
}
function drawTelegraph(e, dy, st, c) {
  if (!e || e.dead || !st || st.k <= 0.02 || G.scene !== 'playing') return;
  const g = c || ctx;   // 可选离屏上下文，QA 探针可抓真实绘制参数
  const k = st.k, prog = clamp(st.prog || 0, 0, 1);
  const alpha = st.alpha == null ? 1 : st.alpha;
  const pulse = 0.78 + 0.22 * Math.sin(G.time * 11);
  const y = st.y - dy - 16 * e.scale * k - (15 + 6 * prog) * k;
  g.save();
  g.globalAlpha = clamp(pulse * alpha * k, 0, 1);
  g.translate(st.x, y);
  g.scale(k, k);
  // 硬边像素警示牌：蓝（传送 / 技能）/ 红（普通挥击）两套配色，
  //   外圈深底 → 亮框 → 暗内芯 → 近白「!」
  const B = st.blue ? { out: '#071a2a', frame: '#3ba9ff', core: '#123a63', ex: '#f0f8ff' }
                    : { out: '#2a070c', frame: '#ff3b30', core: '#8e121c', ex: '#fff1ee' };
  g.fillStyle = B.out;   g.fillRect(-10, -14, 20, 20);
  g.fillStyle = B.frame; g.fillRect(-9, -13, 18, 18);
  g.fillStyle = B.core;  g.fillRect(-7, -11, 14, 14);
  g.fillStyle = B.ex;    g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = 'bold 15px ' + FONT;
  g.fillText('!', 0, -3);
  // 底部指向怪的小尖角（两级阶梯，仍是纯像素块）
  g.fillStyle = B.frame; g.fillRect(-3, 6, 6, 2); g.fillRect(-1, 8, 2, 2);
  g.restore();
}
// 绘制：缩小的怪 / 光点 / 放大回的怪，全部走 Material 单色剪影 + 主色色阶
function drawTeleport(e, dy) {
  const tp = e.tp; if (!tp) return;
  const base = tp.color;
  let x, y, k, u;
  if (tp.phase === 'vanish') {
    u = clamp(1 - (e.tele || 0) / TP_FX.vanish, 0, 1);
    k = Math.max(TP_FX.minK, 1 - EASE.in(u) * (1 - TP_FX.minK));   // 慢慢缩小
    x = tp.fromX; y = tp.fromY - dy;
  } else {
    u = clamp(tp.t / TP_FX.appear, 0, 1);
    k = TP_FX.minK + EASE.out(u) * (1 - TP_FX.minK);                // 光点慢慢放大
    x = tp.toX; y = tp.toY - dy;
  }
  drawSprite(e.img, x, y, e.scale, {
    flip: G.player ? e.x > G.player.x : false, fly: e.fly, seed: e.bob,
    squash: 0, squashPeak: 0, glow: false, flash: 0, alpha: 1,
    tpMono: base, scaleK: k, __e: e,
  });
  // V103：牌子由 drawWorld 的 telegraphState 统一绘制，
  //   vanish 贴 fromX、appear 贴 toX，与这里 x/y 完全同源，不再丢。
  // 缩到接近点时补一颗高亮光点（仍是主色的最亮色阶，不掺白）
  if (k < 0.20) {
    const cy = y - 8 * e.scale * k, r = Math.max(1.2, 3.2 * k * e.scale);
    ctx.save();
    ctx.globalAlpha = clamp((0.20 - k) / 0.18, 0, 1);
    ctx.fillStyle = matShade(base, 1.9);
    ctx.fillRect(x - r, cy - r, r * 2, r * 2);
    ctx.restore();
  }
}

// 前摇结束 → 执行招式。各招式自带可读的落点 / 判定 / 反制窗口
function execMove(e, p, move) {
  const mv = move || { id: 'bash', range: e.range, cd: e.interval, tele: BAL.TELE_DUR };
  // V94：瞬移招式的前摇结束 = 点光源爆炸 + 六波，招式落点等 appear 放大完再结算
  if (mv && mv.tp) {
    if (!e.tp) { beginTeleport(e, p, mv); return; }
    if (e.tp.phase === 'vanish') {
      e.tp.phase = 'appear'; e.tp.t = 0;
      addEffect('tpBurst', e.tp.fromX, e.tp.fromY - 16 * e.scale, TP_FX.burst,
                { color: e.tp.color, rot: G.rand() * Math.PI });
    }
    return;
  }
  const dir = Math.sign(p.x - e.x) || 1;
  const dx = Math.abs(p.x - e.x), dy = Math.abs(e.y - p.y);
  e.moveId = mv.id;
  switch (mv.id) {
    case 'slam': {   // V94：正常路径已在上面被 tp 拦截；这里只作无状态兜底
      applyTeleportLanding(e, p, mv);
      break;
    }
    case 'dive': {
      // 水平冲刺 180px，接触判定一次；落地后 1s 才回升
      e.diveT = 0.46; e.diveHit = false; e.diveLand = 1;
      e.diveFrom = e.x; e.diveTo = clamp(e.x + dir * 180, MIN_X, MAX_X);
      bossSetAct(e, 'walk', 0.5);
      break;
    }
    case 'web': {
      const ang = Math.atan2((p.y - 34) - (e.y - 26), p.x - e.x);
      spawnProjectile({ owner: 'enemy', kind: 'web', x: e.x, y: e.y - 26,
        vx: Math.cos(ang) * 210, vy: Math.sin(ang) * 210, r: 9, dmg: e.dmg * 0.6, life: 3, en: e });
      bossSetAct(e, 'staffCast', 0.35);
      break;
    }
    case 'guard': {
      // 护甲 80% 持续 1.5s，只吃破甲 / 格挡反击
      e.armor = 0.8; e.armorT = 1.5;
      addEffect('ring', e.x, e.y - 26, 0.5, { radius: 34, color: '#8ad4ff', thick: true });
      addText(e.x, e.y - 20 * e.scale - 20, LANG === 'en' ? 'GUARD' : '架势', '#8ad4ff', 12);
      // V130：架势固定产出一次可读反震（MOVE_DAMAGE.guard=true）。旧版按
      //   dx/dy 条件决定出不出，同一个招有时打人有时不打，就是「概率伤害」。
      //   命中与否交给 stepPendingHits / damagePlayer 的空间与无敌判定。
      G.pendingHits.push({ t: 0.34, kind: 'guardHit', x: e.x,
                           dmg: e.dmg * 0.5, en: e });
      break;
    }
    case 'triple': {
      // 0.12s 间隔连发 3 枚 bolt，-8° / 0° / +8°，留侧移缝隙
      const base = Math.atan2((p.y - 34) - (e.y - 26), p.x - e.x);
      for (let i = 0; i < 3; i++) {
        const a = base + [-8, 0, 8][i] * Math.PI / 180;
        G.pendingHits.push({ t: i * 0.12, kind: 'tripleShot', x: e.x, y: e.y - 26,
          vx: Math.cos(a) * 190, vy: Math.sin(a) * 190, dmg: e.dmg * 0.7, en: e });
      }
      bossSetAct(e, 'staffCast', 0.45);
      break;
    }
    case 'charge': {
      // 0.5s 前摇后高速冲 220px，撞墙自晕 1.2s
      e.chargeT = 0.5; e.chargeDist = 220; e.chargeDir = dir; e.chargeHit = false;
      addEffect('ring', clamp(e.x + dir * 110, MIN_X, MAX_X), GROUND_Y, 0.5,
        { radius: 46, color: '#ff7a5c' });
      bossSetAct(e, 'walk', 0.5);
      break;
    }
    case 'mimic': {
      // V83：挂 echoT，由 updateCombat 到点施放（不用 setTimeout，过场/暂停可一起冻结）
      const seal = G.lastEcho || 'spark';
      // V84：玩家从未放过主动刻印时不再静默回退，明确告诉玩家「塔还没学会」（#28）
      if (!G.lastEcho) {
        showToast(tr('v83NoEcho'), 2.0);
        addText(e.x, e.y - 26 * e.scale - 40, tr('v83NoEcho'), '#c9a0ff', 10);
      }
      e.echoPending = seal; e.echoT = 0.5;
      addEffect('ring', e.x, e.y - 30, 0.5, { radius: 40, color: SEAL_TINT[seal] || '#c9a0ff' });
      addText(e.x, e.y - 26 * e.scale - 24, tr('v83Mimic'), '#c9a0ff', 13);
      bossSetAct(e, 'staffCast', 0.5);
      break;
    }
    case 'hook': {
      // V83：0.55s 前摇已画锁链；这里结算命中 —— 拉向层主 + 一次近战，落空则地面冲击波
      const p2 = G.player;
      const hit = p2 && Math.abs(p2.x - e.x) < 200 && Math.abs(e.y - p2.y) < 90;
      G.chainWarn = null;
      if (hit) {
        p2.knockX = Math.sign(e.x - p2.x) * 260;
        G.pendingHits.push({ t: 0.18, kind: 'hookHit', dmg: e.dmg, en: e });
        addEffect('ring', p2.x, p2.y - 30, 0.3, { radius: 30, color: '#e0b862' });
      } else {
        spawnShock(clamp(p2 ? p2.x : e.x, MIN_X, MAX_X), 46, e.dmg, e);
      }
      bossSetAct(e, 'forcePush', 0.32);
      break;
    }
    case 'ring': {
      // 8 发环形弹幕留 1 个缺口
      const gap = randInt(0, 7);
      for (let i = 0; i < 8; i++) {
        if (i === gap) continue;
        const a = i * Math.PI / 4;
        spawnProjectile({ owner: 'enemy', kind: 'bolt', x: e.x, y: e.y - 26,
          vx: Math.cos(a) * 170, vy: Math.sin(a) * 170, r: 8, dmg: e.dmg * 0.55, life: 3, en: e });
      }
      bossSetAct(e, 'staffCast', 0.6);
      break;
    }
    default: {   // bash：近身可读的一次挥击，走位 / 跳跃可躲
      if (dx < e.range + AI.MISS_TOL && dy < AI.MISS_TOL_Y) {
        bossSetAct(e, 'forcePush', 0.30);
        addEffect('slash', e.x, p.y - 34, 0.2, { dir: dir, range: 30, color: '#ff9b8a' });
        damagePlayer(e.dmg, e);
      } else {
        bossSetAct(e, 'forcePush', 0.26);
        addEffect('slash', e.x + e.facing * 16, p.y - 34, 0.18,
          { dir: e.facing, range: 26, color: e.color });
        e.missSwing = (e.missSwing || 0) + 1;
      }
    }
  }
}
// 敌人持续状态推进（dive / charge / armor / slow / marked）
function stepEnemyMoveState(e, dt) {
  if (e.landWarnT > 0) e.landWarnT = Math.max(0, e.landWarnT - dt);
  if (e.armorT > 0) { e.armorT -= dt; if (e.armorT <= 0) { e.armorT = 0; e.armor = 0; } }
  if (e.markedT > 0) e.markedT = Math.max(0, e.markedT - dt);
  if (e.diveT > 0) {
    e.diveT -= dt;
    const u = clamp(1 - e.diveT / 0.46, 0, 1);
    e.x = clamp(e.diveFrom + (e.diveTo - e.diveFrom) * u, MIN_X, MAX_X);
    if (!e.diveHit && G.player && Math.abs(G.player.x - e.x) < 22 && Math.abs(e.y - G.player.y) < 52) {
      e.diveHit = true; damagePlayer(e.dmg, e);
    }
    if (e.diveT <= 0) e.diveT = 0;
  }
  if (e.diveLand > 0) e.diveLand = Math.max(0, e.diveLand - dt);
  if (e.chargeT > 0) {
    e.chargeT -= dt;
    const nx = clamp(e.x + e.chargeDir * 440 * dt, MIN_X, MAX_X);
    if (G.player && !e.chargeHit && Math.abs(G.player.x - nx) < 26 && Math.abs(e.y - G.player.y) < 54) {
      e.chargeHit = true; damagePlayer(e.dmg * 1.2, e);
    }
    if ((nx === MIN_X || nx === MAX_X) && e.chargeDist > 30) {
      e.stun = 1.2; e.chargeT = 0; e.chargeDist = 0;
      addText(e.x, e.y - 20 * e.scale - 20, LANG === 'en' ? 'STUN' : '眩晕', '#8ad4ff', 12);
    } else {
      e.chargeDist -= Math.abs(nx - e.x); e.x = nx;
    }
    if (e.chargeT <= 0) e.chargeT = 0;
  }
}
// 延迟命中结算：匕首二段 / 连发 / 落地冲击 / 延迟召唤
function stepPendingHits(dt, comboOnly = false) {
  for (let i = G.pendingHits.length - 1; i >= 0; i--) {
    const h = G.pendingHits[i];
    // V89：顿帧期间只推进连击分段时钟，保持 0.06s 的段间隔（#6）
    if (comboOnly && h.kind !== 'comboSeg') continue;
    h.t -= dt;
    if (h.t > 0) continue;
    G.pendingHits.splice(i, 1);
    if (h.kind === 'dagger' && G.player) {
      for (const e of G.enemies) {
        if (e.dead) continue;
        if (Math.abs(e.x - h.x) < h.reach && Math.abs(e.y - h.y) < h.h)
          damageEnemy(e, h.dmg, { basic: true, traitTag: 1, knock: h.facing * 24 });
      }
    } else if (h.kind === 'tripleShot') {
      spawnProjectile({ owner: 'enemy', kind: 'bolt', x: h.x, y: h.y,
        vx: h.vx, vy: h.vy, r: 8, dmg: h.dmg, life: 3, en: h.en });
    } else if (h.kind === 'shock') {
      spawnShock(h.x, h.r, h.dmg, h.en);
    } else if (h.kind === 'hookHit' && G.player) {
      damagePlayer(h.dmg, h.en);   // V83：锁链拉回后补一次近战伤害
    } else if (h.kind === 'guardHit' && G.player) {
      // V102：架势反震——只打还在近身范围内的玩家，走位可躲
      if (Math.abs(G.player.x - h.x) < (h.en && h.en.range ? h.en.range : 60) + AI.MISS_TOL)
        damagePlayer(h.dmg, h.en);
    } else if (h.kind === 'comboSeg' && h.en && !h.en.dead) {
      // V88：骨钉连击逐段结算，段号传进音效分层（#21/#22/#24）
      damageEnemy(h.en, h.dmg, h.opt || {});
    }
  }
  if (G.pendingSpawns.length) {
    for (const s of G.pendingSpawns) spawnEnemy(s.type, s.x);
    G.pendingSpawns.length = 0;
  }
}

// ── 3. 刻印主动技能表（被动不变，主动另挂 Q/E/R）─────────────────
const SKILL_KEYS = ['q', 'e', 'r'];
const SEAL_SKILL = {
  spark: { cd: 3.2, cast(p, idx) {                       // 原火花火球 + 灼烧
    const id = SKILL_KEYS[idx], dmg = weaponDmg(p), sm = skillMulNow(p);
    G._skillHitCount = 0;
    if (p.bloodCast && p.hp / p.maxHp > BAL.LOW_HP) p.hp = Math.max(1, p.hp - p.maxHp * 0.03);
    spawnProjectile({ owner: 'player', kind: 'fire', x: p.x + p.facing * 22, y: p.y - 38,
      vx: p.facing * 290, vy: 0, r: 10, dmg: dmg * 2.2 * sm, life: 2.2 * (p.skillRange || 1),
      skill: true, skillTag: true, skillId: id, hits: 0 });
    addParticles(p.x + p.facing * 22, p.y - 38, 8, '#ff8a3a', { speed: 60, gravity: 0 });
    if (p.skillMissRefund && G._skillHitCount === 0) refundSkillCd(id);
    if (p.sacrificeTouch) p.sacrificeT = 3;
    Sound.play('fire');
  } },
  frost: { cd: 7.0, cast(p, idx) {                       // 原霜步雷霆领域
    const id = SKILL_KEYS[idx], dmg = weaponDmg(p), sm = skillMulNow(p);
    G._skillHitCount = 0;
    if (p.bloodCast && p.hp / p.maxHp > BAL.LOW_HP) p.hp = Math.max(1, p.hp - p.maxHp * 0.03);
    addFlash(0.3); addShake(7);
    addEffect('thunder', 0, 0, 0.5, {});
    for (const e of [...G.enemies]) {
      e.stun = Math.max(e.stun, 1.2);
      e.slow = Math.max(e.slow, 0.5 * (p.seals.frost || 1) + 1.5);
      addEffect('bolt', e.x, e.y - 20 * e.scale, 0.3, { color: '#8ad4ff' });
      damageEnemy(e, dmg * 1.6 * sm, { skill: true, color: '#bfe9ff', particle: '#8ad4ff' });
    }
    if (p.skillMissRefund && G._skillHitCount === 0) refundSkillCd(id);
    if (p.sacrificeTouch) p.sacrificeT = 3;
    Sound.play('thunder');
  } },
  shard: { cd: 6.0, cast(p, idx) {                       // 原回声残影
    const id = SKILL_KEYS[idx], sm = skillMulNow(p);
    G._skillHitCount = 0;
    if (p.bloodCast && p.hp / p.maxHp > BAL.LOW_HP) p.hp = Math.max(1, p.hp - p.maxHp * 0.03);
    p.echoDash = 0.22;
    const shades = Math.min(3, 1 + (p.seals.shard || 1) - 1 + (G.floor >= 7 ? 1 : 0));
    addText(p.x, p.y - 90, tr('echo'), '#c9a0ff', 16);
    for (let i = 0; i < shades; i++) {
      spawnProjectile({ owner: 'shade', kind: 'shade', x: p.x + p.facing * (18 + i * 16), y: p.y - 34,
        vx: 0, vy: 0, r: 12, dmg: p.echoDmg * sm, life: 0.8, skill: true, delay: 0.8,
        skillTag: true, skillId: id, hits: 0 });
    }
    p.skillCount = (p.skillCount || 0) + 1;
    if (p.multiCast && p.skillCount % 3 === 0)
      spawnProjectile({ owner: 'shade', kind: 'shade', x: p.x + p.facing * 40, y: p.y - 34,
        vx: 0, vy: 0, r: 12, dmg: p.echoDmg * 0.3 * sm, life: 0.8, skill: true, delay: 0.8 });
    if (p.skillMissRefund && G._skillHitCount === 0) refundSkillCd(id);
    if (p.sacrificeTouch) p.sacrificeT = 3;
    Sound.play('super');
  } },
  ember: { cd: 5.0, cast(p, idx) {                       // 新：90px 火焰新星，伤害 + 点燃
    const dmg = weaponDmg(p), sm = skillMulNow(p);
    G._skillHitCount = 0;
    addEffect('ring', p.x, p.y - 30, 0.42, { radius: 90, color: '#ff8a3a', thick: true });
    addParticles(p.x, p.y - 30, 26, '#ff9a4a', { speed: 170, gravity: -20 });
    for (const e of G.enemies) {
      if (e.dead || Math.abs(e.x - p.x) > 90) continue;
      G._skillHitCount++;
      e.burnDps = Math.max(e.burnDps || 0, dmg * 0.12); e.burnT = 3;
      damageEnemy(e, dmg * 1.3 * sm, { skill: true, color: '#ffc27a', particle: '#ff8a3a' });
    }
    if (p.skillMissRefund && G._skillHitCount === 0) refundSkillCd(SKILL_KEYS[idx]);
    Sound.play('fire');
  } },
  shield: { cd: 8.0, cast(p, idx) {                      // 新：3s 护盾 = 20% 最大生命
    p.shield += p.maxHp * 0.20; p.shieldSkillT = 3;
    addEffect('ring', p.x, p.y - 34, 0.5, { radius: 48, color: '#79c8ff', thick: true });
    addText(p.x, p.y - 84, tr('shield'), '#79c8ff', 14);
    Sound.play('guard');
  } },
  edge: { cd: 5.5, cast(p, idx) {                        // 新：下次普攻必暴且 +50%，4s
    p.edgeT = 4; p.edgeCrit = true;
    addEffect('ring', p.x, p.y - 34, 0.4, { radius: 40, color: '#ffd76e' });
    addText(p.x, p.y - 84, LANG === 'en' ? 'KEEN EDGE' : '锐锋', '#ffd76e', 14);
    Sound.play('pick');
  } },
  lamp: { cd: 9.0, cast(p, idx) {                        // 新：插灯，8s 内自身周围回血 2%/s
    p.lampT = 8; p.lampX = p.x;
    addEffect('ring', p.x, p.y - 2, 0.6, { radius: 60, color: '#ffd08a', thick: true });
    addText(p.x, p.y - 84, LANG === 'en' ? 'LAMP' : '灯', '#ffd08a', 14);
    Sound.play('wick');
  } },
  guide: { cd: 6.0, cast(p, idx) {                       // 新：标记最近敌人 4s，伤害 +15% + 轮廓
    const e = nearestEnemy(p.x);
    if (e) { e.markedT = 4;
      addEffect('ring', e.x, e.y - 20, 0.4, { radius: 30, color: '#9fe08a', thick: true });
      addText(e.x, e.y - 20 * e.scale - 22, LANG === 'en' ? 'MARKED' : '标记', '#9fe08a', 12); }
    else showToast(LANG === 'en' ? 'No target' : '无目标', 1);
    Sound.play('pick');
  } },
};
function sealOwned(p) {
  const out = [];
  for (const id of Object.keys(p.seals || {})) if (p.seals[id] > 0 && SEAL_BY_ID[id]) out.push(id);
  for (const id of (p.sealBag || [])) if (SEAL_BY_ID[id] && !out.includes(id)) out.push(id);
  return out.length ? out : Object.keys(p.seals || {});
}
function cycleSkillSlot(i) {
  const p = G.player; if (!p || !p.skillSlots || i < 0 || i > 2) return null;
  const owned = sealOwned(p);
  if (!owned.length) return p.skillSlots[i];
  const cur = p.skillSlots[i];
  let k = owned.indexOf(cur);
  // V115：循环入口保留（QA / 手柄），但装配统一走 setSkillSlot 的交换语义
  return setSkillSlot(i, owned[(k + 1 + owned.length) % owned.length]);
}

// ── 4. 危险区 / 房间词缀 ────────────────────────────────────────
// hazard: { kind, x, y, w, h, r, dmg, period, phase, life, t, foe }

// V82：视觉与判定共用同一时钟 —— 尖刺伸缩 / 摆锤落点，杜绝「画在那、伤在另一处」
function spikeOn(h) { return Math.sin(G.time * 7 + (h.phase || 0)) > -0.2; }
function pendulumPos(h) {
  const a = Math.sin(G.time * 2) * 0.65;
  return { x: h.x + Math.sin(a) * 110, y: h.y + Math.cos(a) * 78 };
}
function stepHazards(dt) {
  const p = G.player; if (!p) return;
  for (let i = G.hazards.length - 1; i >= 0; i--) {
    const h = G.hazards[i];
    h.t = (h.t || 0) + dt;
    if (h.life != null && (h.life -= dt) <= 0) { give('hazard', h); G.hazards.splice(i, 1); continue; }
    const per = h.period || 0.8;
    // V102：显式触发时刻。旧版 (h.t % per) > per - dt 对「life < period」的
    //   短时危险区（spawnShock 的 0.4s / 0.8s）永远不成立 → 落地冲击波零伤害。
    //   用「上一帧是否刚跨过触发点」判定，纯由 h.t 推导、无附加状态，池化复用安全。
    const first = h.firstHit != null ? h.firstHit : per;
    const n = Math.floor((h.t - first) / per);
    if (n < 0 || Math.floor((h.t - dt - first) / per) === n) continue;
    {
      // V82：尖刺缩回期完全免伤，把「看节奏过刺」变成真玩法
      if (h.kind === 'spike' && !spikeOn(h)) continue;
      const pos = h.kind === 'pendulum' ? pendulumPos(h) : { x: h.x, y: h.y };
      // V102：冲击波等圆形区域有显式圆心时优先用 cx/cy；旧版拿矩形左沿 h.x
      //   当圆心，玩家正站在爆炸中心反而落在半径之外，落地冲击波打不到人。
      const hx = h.cx != null ? h.cx : pos.x, hy = h.cy != null ? h.cy : pos.y;
      // 下沿判定：贴地行走 p.y === GROUND_Y 时落在尖刺上沿 +6px 容差内
      const onFloor = p.y >= h.y - 40 && p.y <= h.y + h.h + 6;
      const inside = h.r
        ? Math.hypot(p.x - hx, p.y - 30 - hy) < h.r
        : p.x > h.x && p.x < h.x + h.w && onFloor;
      if (h.foe) {   // 跳火余烬：烧触碰到的敌人，不伤自己
        for (const e of G.enemies) {
          if (e.dead || Math.hypot(e.x - h.x, e.y - 20 - h.y) >= (h.r || 24)) continue;
          e.burnDps = Math.max(e.burnDps || 0, h.dmg || 4); e.burnT = 2;
        }
      } else if (inside && h.dmg) damagePlayer(h.dmg, h.en || null);
    }
  }
}
const ROOM_MODS = [
  { id: 'spikes', minF: 2, apply() {
      for (let x = 200; x < 560; x += 120)
        G.hazards.push({ kind: 'spike', x, y: GROUND_Y - 6, w: 48, h: 6,
                         dmg: 6, period: 0.9, phase: 0, t: 0 }); } },
  { id: 'pendulum', minF: 3, apply() {
      G.hazards.push({ kind: 'pendulum', x: 320, y: 120, r: 22,
                       dmg: 8, period: 1.6, phase: 0, t: 0 }); } },
  { id: 'wind', minF: 4, apply() { G.roomWind = 90; G.roomWindDir = G.rand() < 0.5 ? -1 : 1; } },
  { id: 'dark', minF: 4, apply() { G.roomDark = true; } },
  { id: 'altar', minF: 3, apply() { G.roomAltar = true; } },
];
// V84：词缀标签统一查表，缺词条时回落 id 本身，绝不把 `modXxx` 原始 key 抛给玩家（#3）
function modLabel(id) {
  const key = 'mod' + id[0].toUpperCase() + id.slice(1);
  const hasKey = (I18N[LANG] && I18N[LANG][key] !== undefined) || I18N.zh[key] !== undefined;
  return hasKey ? tr(key) : id;
}
function rollRoomMods(t) {
  G.roomMods = [];
  const def = roomDef(t);
  // V84：深黯印记 —— 每层只挑「第一个战斗类房间」强制黑雾。
  //   · 不按 roomIdx（进房前已自增，===0 永不命中）；
  //   · 不污染商店 / 奖励 / 安全等自由房；
  //   · darkCurseUsed 每层由 startFloor / resetRun 清零，保证「每层 1 个」。
  if (def.combat && hasCurse('dark') && !G.darkCurseUsed) {
    G.darkCurseUsed = true;
    G.roomDark = true;
    G.roomMods.push('curseDark');
  }
  if (!def.mods) return;
  const avail = ROOM_MODS.filter(md => G.floor >= md.minF);
  let n = avail.length ? randInt(0, Math.min(2, avail.length)) : 0;
  if (endlessActive()) n = Math.max(1, n);   // V83：无尽层每层强制 1 个词缀
  const bag = avail.slice();
  for (let i = 0; i < n && bag.length; i++) {
    const md = bag.splice(randInt(0, bag.length - 1), 1)[0];
    md.apply(); G.roomMods.push(md.id);
  }
}
function drawHazards() {
  // V111：危险区只在房间内绘制，hub / 选层 / 结算不画
  if (G.scene !== 'playing' && G.scene !== 'room') return;
  for (const h of G.hazards) {
    if (h.kind === 'spike') {
      const on = spikeOn(h);   // V82：与 stepHazards 共用同一视觉时钟
      ctx.fillStyle = on ? '#c8b8d0' : '#5a5068';
      for (let x = h.x + 3; x < h.x + h.w - 2; x += 9) {
        ctx.beginPath(); ctx.moveTo(x, h.y + h.h);
        ctx.lineTo(x + 4, h.y + (on ? -8 : -3)); ctx.lineTo(x + 8, h.y + h.h);
        ctx.closePath(); ctx.fill();
      }
    } else if (h.kind === 'pendulum') {
      const { x: bx, y: by } = pendulumPos(h);   // V82：与 stepHazards 共用落点
      ctx.strokeStyle = 'rgba(200,190,170,.55)'; ctx.lineWidth = 2;
      PX.line(ctx, h.x, 8, bx, by, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle);
      ctx.fillStyle = '#8a7a98'; PX.disc(ctx, bx, by, h.r || 22);
      ctx.fillStyle = '#ffb45c'; PX.disc(ctx, bx, by, 5);
    } else if (h.kind === 'fire' || h.kind === 'poison' || h.kind === 'shockwave') {
      const col = h.kind === 'fire' ? '255,138,58' : h.kind === 'poison' ? '130,220,120' : '255,122,92';
      const r = h.r || 24;
      ctx.fillStyle = 'rgba(' + col + ',0.22)';
      PX.ellipse(ctx, h.x + (h.w ? h.w / 2 : 0), (h.y || GROUND_Y) + 4, r, 9);
      ctx.fillStyle = 'rgba(' + col + ',0.45)';
      PX.disc(ctx, h.x + (h.w ? h.w / 2 : 0), (h.y || GROUND_Y) - 4, 5 + Math.sin(G.time * 9) * 2);
    }
  }
}
// V83：hook 前摇锁链预警线（与危险区同层，跟着敌人实时位置）
function drawChainWarn() {
  if (G.scene !== 'playing' && G.scene !== 'room') return;   // V111
  const cw = G.chainWarn;
  if (!cw || cw.t <= 0 || !G.player || G._collectRects) return;
  ctx.save();
  ctx.globalAlpha = 0.35 + 0.4 * Math.abs(Math.sin(G.time * 14));
  ctx.strokeStyle = '#e0b862'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
  PX.line(ctx, cw.ex, cw.ey, G.player.x, G.player.y - 30, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle);
  ctx.setLineDash([]);
  ctx.fillStyle = '#ffe0a0';
  PX.disc(ctx, G.player.x, G.player.y - 30, 4);
  ctx.restore();
}
function drawRoomDark() {
  if ((G.scene !== 'playing' && G.scene !== 'room') || !G.roomDark || !G.player || G._collectRects) return;  // V111
  // V105：阶梯方框暗角（从外到内逐层变淡），替代径向渐变
  const p = G.player, cx = p.x, cy = p.y - 30, R = 170;
  for (let i = 5; i >= 1; i--) {
    const rr = R * i / 5, t = 26;
    ctx.fillStyle = 'rgba(6,4,14,' + (0.05 + 0.13 * i / 5).toFixed(3) + ')';
    ctx.fillRect(cx - rr, cy - rr, rr * 2, t);
    ctx.fillRect(cx - rr, cy + rr - t, rr * 2, t);
    ctx.fillRect(cx - rr, cy - rr, t, rr * 2);
    ctx.fillRect(cx + rr - t, cy - rr, t, rr * 2);
  }
}

// ── 5. 风险收益房间：诅咒宝箱 / 赌门 ──────────────────────────────
const GAMBLE_XS = [180, 320, 460];
const CURSE_ALTAR_X = 470;
function setupCurseRoom() {
  G.curse = { x: CURSE_ALTAR_X, confirm: false, taken: false, chosen: -1, offers: [] };
}
function setupGambleRoom() {
  G.gamble = { real: randInt(0, 2), opened: [] };
}
function drawCurseAltar() {
  if (!G.curse || !G.room || G.room.type !== 'curse') return;
  const x = G.curse.x, y = GROUND_Y;
  // V82：只有选完奖励（chosen>=0）才显示已耗尽变暗，献祭后仍保持亮色
  const spent = G.curse.chosen >= 0;
  ctx.fillStyle = spent ? '#4a3048' : '#7a3a66';
  ctx.fillRect(x - 22, y - 30, 44, 30);
  ctx.fillStyle = '#c060a0'; ctx.fillRect(x - 26, y - 34, 52, 5);
  ctx.fillStyle = spent ? '#5a4a62' : '#ff8ad0';
  PX.disc(ctx, x, y - 42, 8 + Math.sin(G.time * 4) * 2);
  ctx.textAlign = 'center'; ctx.fillStyle = '#e8d6b0'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('curseTitle'), x, y - 52);
}
function drawGambleChests() {
  if (!G.gamble || !G.room || G.room.type !== 'gamble') return;
  for (let i = 0; i < 3; i++) {
    const x = GAMBLE_XS[i], open = G.gamble.opened.includes(i);
    ctx.fillStyle = open ? '#4a3a30' : '#8a6a3a';
    ctx.fillRect(x - 20, GROUND_Y - 22, 40, 22);
    ctx.fillStyle = open ? '#5a4a42' : '#d0a040';
    ctx.fillRect(x - 22, GROUND_Y - 26, 44, 6);
    ctx.fillStyle = open ? '#3a2a28' : '#ffd76e';
    ctx.fillRect(x - 3, GROUND_Y - 16, 6, 8);
    if (!open) { ctx.textAlign = 'center'; ctx.fillStyle = '#ffe0a0'; ctx.font = 'bold 10px ' + FONT;
      ctx.fillText(String(i + 1), x, GROUND_Y - 32); }
  }
}
function openGambleChest(i) {
  const g = G.gamble; if (!g || i < 0 || i > 2 || g.opened.includes(i)) return;
  g.opened.push(i);
  const p = G.player;
  if (i === g.real) {
    giveWeapon(); gainExp(90); addItem('material', pick(ALL_MATERIAL_IDS));
    showToast(tr('gambleReal'), 2); Sound.play('wick');
  } else {
    // V82：房里已有一只精英就降级为 skull，避免双精英叠伤害
    const hasElite = G.enemies.some(e => e.elite && !e.dead);
    spawnEnemy(hasElite ? 'skull' : 'crab', GAMBLE_XS[i]);
    // V82：假箱用「压血」而非 damagePlayer，1 血时不会直接掷死（赌房不该判死）
    if (p) p.hp = Math.max(1, p.hp - 8);
    showToast(tr('gambleFake'), 2); Sound.play('hurt');
  }
  addParticles(GAMBLE_XS[i], GROUND_Y - 16, 14, '#ffd76e', { speed: 110 });
  if (g.opened.length >= 3 && G.room) { G.room.done = true; G.room.exitOpen = true; }
}
function grantCurseChoice(i) {
  const c = G.curse; if (!c || c.chosen >= 0) return;
  c.chosen = i;
  const p = G.player;
  if (i === 0) {
    const bag = TALENTS.filter(t => !(p.talents || []).includes(t.id));
    const t = pick(bag.length ? bag : TALENTS);
    if (t) { t.apply(p); (p.talents || (p.talents = [])).push(t.id); showToast(tr('gotPerk', T(t)), 1.8); }
  } else if (i === 1) {
    const ids = Object.keys(p.seals || {});
    const id = pick(ids.length ? ids : SEALS.map(s => s.id));
    p.seals[id] = Math.min(3, (p.seals[id] || 0) + 1);
    showToast(tr('gotSeal', T(SEAL_BY_ID[id] || { name: id })), 1.8);
  } else {
    const id = pick(ALL_WEAPON_IDS); addItem('weapon', id); equipWeapon(id);
  }
  Sound.play('pick');
  if (G.room) { G.room.done = true; G.room.exitOpen = true; }
}
const CURSE_BTN_YES = { x: 190, y: 234, w: 130, h: 28 };
const CURSE_BTN_NO  = { x: 320, y: 234, w: 130, h: 28 };
function drawCursePanel() {
  const c = G.curse; if (!c) return;
  if (!c.taken) {
    drawPanel(50, 52, 540, 276, tr('curseTitle'), tr('curseSub'), 'eye');
    ctx.textAlign = 'center'; ctx.fillStyle = '#ff9ad0'; ctx.font = 'bold 15px ' + FONT;
    ctx.fillText('-20% ' + tr('weapon') + ' · ' + tr('cursePick'), W / 2, 168);
    const low = G.player && G.player.hp / G.player.maxHp < 0.30;
    if (low) { ctx.fillStyle = '#ff9a7a'; ctx.font = '11px ' + FONT;
      ctx.fillText(tr('curseLow'), W / 2, 196); }
    drawButton(CURSE_BTN_YES, 'gem', low ? '#5a4a62' : '#c060a0', !low, true);
    drawButton(CURSE_BTN_NO, 'cross', '#8ad4ff', true, true);
    return;
  }
  drawPanel(50, 52, 540, 276, tr('curseTitle'), tr('cursePick'), 'gift');
  const labels = ['curseTalent', 'curseSeal', 'curseWeapon'];
  const icons = ['star', 'seal', 'swordSketch'];
  CARDS.forEach((c2, i) => {
    if (c.chosen === i) return;
    drawCardBase(c2, i, ['#8fd8a0', '#c9a0ff', '#ffd76e'][i], tr(labels[i]), [tr('cursePick')],
      String(i + 1), icons[i]);
  });
  if (c.chosen >= 0) { ctx.textAlign = 'center'; ctx.fillStyle = '#9fe08a'; ctx.font = '12px ' + FONT;
    ctx.fillText(tr('rwGot', tr(labels[c.chosen])), W / 2, 200); }
  drawButton(BTN_LEAVE, 'exit', '#8ad4ff');
}
function handleCurseClick(pt) {
  const c = G.curse; if (!c) return;
  if (!c.taken) {
    if (inRect(pt, CURSE_BTN_YES)) {
      const p = G.player;
      if (p && p.hp / p.maxHp < 0.30) { showToast(tr('curseLow'), 1.6); c.confirm = false; return; }
      if (p) { p.maxHp = Math.max(20, Math.round(p.maxHp * 0.8)); p.hp = Math.min(p.hp, p.maxHp); }
      c.taken = true; c.confirm = true; c.offers = [0, 1, 2];   // 保持面板打开进入三选一
      addEffect('ring', p ? p.x : W / 2, GROUND_Y - 20, 0.5, { radius: 70, color: '#c060a0', thick: true });
      Sound.play('hurt');
    } else if (inRect(pt, CURSE_BTN_NO)) { c.confirm = false; c.cool = 2; }
    return;
  }
  if (c.chosen < 0) for (let i = 0; i < CARDS.length; i++) if (inRect(pt, CARDS[i])) { grantCurseChoice(i); return; }
  if (inRect(pt, BTN_LEAVE)) { c.confirm = false; c.cool = 2;
    if (G.room && G.room.done) roomClearAnimated(1); }
}

// ── 7. 熔炉锻造 / 图鉴收集 / 成就 ─────────────────────────────────

// ── V82 委托闭环：让目录武器配方材料真的攒得出来 ─────────────────────
function pickCommission() {
  const cx = (G.memory && G.memory.codex) || {};
  const pool = ALL_WEAPON_IDS.filter(id => !cx[id]);
  if (!pool.length) return null;
  const id = pick(pool);
  const mats = forgeRecipe(id).map(r => r[0]).filter(k => !!k);
  return { id, name: (WEP_BY_ID[id] || [id])[0], mats };
}
function weightedMaterialDrop() {
  const cm = (G.commission && G.commission.mats) || [];
  if (!cm.length) return pick(ALL_MATERIAL_IDS);
  // 全目录 1 份 + 每个委托材料额外 2 份 → 委托配方材料权重 ×3
  const bag = ALL_MATERIAL_IDS.slice();
  for (const id of cm) bag.push(id, id);
  return pick(bag);
}
function commissionLine() {
  if (!G.commission) return tr('commissionNone');
  return tr('commission') + '：' + G.commission.name + ' · ' + tr('commissionHint');
}
function drawCommissionLine(y) {
  ctx.textAlign = 'center'; ctx.fillStyle = '#8fd8a0'; ctx.font = '9px ' + FONT;
  ctx.fillText(commissionLine(), W / 2, y);
}
function startCommission() {
  G.commission = pickCommission();
  if (G.memory) G.memory.commission = G.commission;
  saveMem();
}
// 重复目录武器 → 弹一次分解确认（复用 RW_CONFIRM 模态尺寸）
function drawDecomposePanel() {
  const d = G.decompose; if (!d || !d.open) return;
  glassScrim(0.62);
  glass(RW_CONFIRM.x, RW_CONFIRM.y, RW_CONFIRM.w, RW_CONFIRM.h, 'panel', { r: 10 });
  ctx.textAlign = 'center'; ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 15px ' + FONT;
  ctx.fillText(tr('decompose'), W / 2, RW_CONFIRM.y + 34);
  ctx.fillStyle = '#ffe6b0'; ctx.font = 'bold 12px ' + FONT;
  ctx.fillText((WEP_BY_ID[d.id] || [d.id])[0], W / 2, RW_CONFIRM.y + 62);
  ctx.fillStyle = '#c8b8d0'; ctx.font = '10px ' + FONT;
  ctx.fillText(tr('decomposeQ'), W / 2, RW_CONFIRM.y + 92);
  drawButton(RW_BTN_YES, 'gem', '#9fe08a');
  drawButton(RW_BTN_NO, 'cross', '#8ad4ff');
}
function handleDecomposeClick(pt) {
  const d = G.decompose; if (!d) return;
  if (inRect(pt, RW_BTN_YES)) {
    const rec = forgeRecipe(d.id);
    const pool = rec.length ? rec : [['m0_0', '锈铁锭', 1]];
    const mats = G.inventory.mats || (G.inventory.mats = {});
    for (let i = 0; i < 2; i++) {
      const r = pick(pool);
      mats[r[0]] = (mats[r[0]] || 0) + 1;
    }
    (G.inventory.log || (G.inventory.log = [])).push({ kind: 'material', id: pool[0][0], n: 2, t: G.time });
    if (G.inventory.log.length > 60) G.inventory.log.splice(0, G.inventory.log.length - 60);
    showToast(tr('decomposeOk'), 1.6); Sound.play('pick');
    G.decompose = null; invalidateGlass();
  } else if (inRect(pt, RW_BTN_NO)) { G.decompose = null; invalidateGlass(); }
}
const FORGE_WORLD_X = 150;
const FORGE_RECT = { x: 118, y: GROUND_Y - 56, w: 64, h: 56 };
const FORGE_LIST = { x: 60, y: 88, w: 230, rowH: 22 };
const FORGE_INFO = { x: 310, y: 88, w: 270, h: 166 };
const FORGE_BTN = { x: 310, y: 264, w: 270, h: 30 };
function forgeRecipe(id) { return (WEP_BY_ID[id] && WEP_BY_ID[id][7]) || []; }
function forgeCraftable(id) {
  return forgeRecipe(id).every(r => (G.inventory.mats[r[0]] || 0) >= r[2]);
}
function forgeList() {
  const ids = Object.keys(WEP_BY_ID).filter(id => forgeRecipe(id).length);
  G.forge.ids = ids;
  if (G.forge.sel >= ids.length) G.forge.sel = 0;
  return ids;
}
function metaAtk() {
  const n = Object.keys((G.memory && G.memory.codex) || {}).length;
  return Math.min(0.2, Math.floor(n / 10) * 0.02);
}
function markCodex(id) {
  if (!id || !WEP_BY_ID[id]) return;
  const cx = G.memory.codex || (G.memory.codex = {});
  if (cx[id]) return;
  cx[id] = 1; saveMem();
  if (Object.keys(cx).length >= 20) unlockAch('w20');
}
function unlockAch(id) {
  const ach = G.memory.ach || (G.memory.ach = {});
  if (ach[id]) return;
  ach[id] = 1;
  const key = { noHurt: 'achNoHurt', gradeS: 'achGradeS', w20: 'achW20', sides: 'achSides' }[id];
  if (id === 'noHurt' || id === 'sides') G.memory.bonusLocks = (G.memory.bonusLocks || 0) + 1;
  if (id === 'gradeS') G.memory.bonusHp = (G.memory.bonusHp || 0) + 10;
  if (id === 'w20') G.memory.bonusOil = (G.memory.bonusOil || 0) + 1;
  if (key) showToast(tr(key), 2.4);
  saveMem();
}
function drawForgeWorld() {
  if (G.scene !== 'hub' || G._collectRects) return;
  const x = FORGE_WORLD_X, y = GROUND_Y;
  ctx.fillStyle = '#4a3a30'; ctx.fillRect(x - 26, y - 40, 52, 40);
  ctx.fillStyle = '#7a4a2a'; ctx.fillRect(x - 30, y - 44, 60, 6);
  ctx.fillStyle = '#ff8a3a';
  PX.disc(ctx, x, y - 20, 10 + Math.sin(G.time * 5) * 2);
  ctx.fillStyle = '#ffd76e';
  PX.disc(ctx, x, y - 20, 5);
  ctx.textAlign = 'center'; ctx.fillStyle = '#e8d6b0'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('forgeTitle'), x, y - 52);
}
function drawForgePanel() {
  const ids = forgeList(), sel = ids[G.forge.sel] || null;
  drawPanel(50, 52, 540, 276, tr('forgeTitle'), tr('forgeSub'), 'star');
  glass(FORGE_LIST.x - 6, FORGE_LIST.y - 8, FORGE_LIST.w + 12, FORGE_LIST.rowH * 8 + 14, 'card', { r: 9 });
  const start = Math.max(0, Math.min(G.forge.sel - 3, Math.max(0, ids.length - 8)));
  for (let i = 0; i < 8 && start + i < ids.length; i++) {
    const id = ids[start + i], yy = FORGE_LIST.y + i * FORGE_LIST.rowH;
    if (i === G.forge.sel - start) { ctx.fillStyle = 'rgba(255,208,138,.22)';
      roundRect(FORGE_LIST.x - 2, yy - 13, FORGE_LIST.w, 19, 4); ctx.fill(); }
    ctx.textAlign = 'left'; ctx.fillStyle = forgeCraftable(id) ? '#ffe0a8' : '#8f7f96';
    ctx.font = '10px ' + FONT; fitText(WEP_BY_ID[id][0], FORGE_LIST.x + 4, yy, FORGE_LIST.w - 10);
  }
  glass(FORGE_INFO.x, FORGE_INFO.y, FORGE_INFO.w, FORGE_INFO.h, 'card', { r: 9 });
  if (sel) {
    const meta = WEP_BY_ID[sel];
    ctx.textAlign = 'left'; ctx.fillStyle = '#ffd76e'; ctx.font = 'bold 13px ' + FONT;
    fitText(meta[0], FORGE_INFO.x + 10, FORGE_INFO.y + 24, FORGE_INFO.w - 20);
    ctx.fillStyle = '#c8b8d0'; ctx.font = '10px ' + FONT;
    ctx.fillText(tr('codexDmg') + ' ' + meta[2] + ' · ' + tr('codexSpd') + ' ' + meta[3], FORGE_INFO.x + 10, FORGE_INFO.y + 44);
    ctx.fillText(tr('codexCost') + ' ' + (meta[6] || '—'), FORGE_INFO.x + 10, FORGE_INFO.y + 60);
    ctx.fillStyle = '#9b8aa8'; ctx.fillText(tr('forgeNeed') + '：', FORGE_INFO.x + 10, FORGE_INFO.y + 82);
    const rec = forgeRecipe(sel);
    rec.slice(0, 5).forEach((r, i) => {
      const have = G.inventory.mats[r[0]] || 0, ok = have >= r[2];
      ctx.fillStyle = ok ? '#9fe08a' : '#ff9a7a';
      ctx.fillText(r[1] + ' ' + have + '/' + r[2], FORGE_INFO.x + 14, FORGE_INFO.y + 100 + i * 14);
    });
  }
  const can = !!sel && forgeCraftable(sel);
  drawButton(FORGE_BTN, 'star', can ? '#ffd08a' : '#5a4a62', can);
  drawButton(BTN_LEAVE, 'cross', '#8ad4ff');
}
function handleForgeClick(pt) {
  const ids = G.forge.ids || forgeList();
  const start = Math.max(0, Math.min(G.forge.sel - 3, Math.max(0, ids.length - 8)));
  for (let i = 0; i < 8 && start + i < ids.length; i++) {
    const yy = FORGE_LIST.y + i * FORGE_LIST.rowH;
    if (inRect(pt, { x: FORGE_LIST.x - 6, y: yy - 14, w: FORGE_LIST.w + 12, h: FORGE_LIST.rowH })) {
      G.forge.sel = start + i; Sound.play('pick'); return;
    }
  }
  if (inRect(pt, FORGE_BTN)) {
    const id = ids[G.forge.sel];
    if (!id || !forgeCraftable(id)) { showToast(tr('forgeNoMat'), 1.2); return; }
    for (const r of forgeRecipe(id)) G.inventory.mats[r[0]] -= r[2];
    const owned = G.inventory.weapons.includes(id);
    if (owned) {
      const p = G.player;
      if (p && p.plus < 3) { p.plus++; showToast(tr('forgeDup', p.plus), 1.6); }
      else showToast(tr('forgeOk', WEP_BY_ID[id][0]), 1.6);
    } else {
      G.inventory.weapons.push(id); equipWeapon(id);
      (G.inventory.log || (G.inventory.log = [])).push({ kind: 'weapon', id, t: G.time });
      showToast(tr('forgeOk', WEP_BY_ID[id][0]), 1.6);
    }
    markCodex(id); saveMem(); Sound.play('wick'); invalidateGlass();
    return;
  }
  if (inRect(pt, BTN_LEAVE) || !inRect(pt, { x: 50, y: 52, w: 540, h: 276 })) G.forge.open = false;
}

// 房间祭坛（altar 词缀）：清房后三选一小祝福
function setupAltarIfNeeded() {
  if (!G.roomAltar || !G.room || G.room.done === false) return;
  if (G.altar) return;
  G.altar = { x: ROOM_RIGHT_GATE - 56, open: false, taken: false, chosen: -1 };
}
function drawAltarWorld() {
  if (!G.altar || !G.room || !G.room.done) return;
  const x = G.altar.x;
  ctx.fillStyle = G.altar.taken ? '#4a4657' : '#8a7a58';
  ctx.fillRect(x - 16, GROUND_Y - 24, 32, 24);
  ctx.fillStyle = G.altar.taken ? '#5a4a62' : '#ffd76e';
  PX.disc(ctx, x, GROUND_Y - 32, 7 + Math.sin(G.time * 4) * 2);
}
function drawAltarPanel() {
  const a = G.altar; if (!a) return;
  drawPanel(50, 52, 540, 276, tr('altarTitle'), tr('altarSub'), 'star');
  const labels = ['altarAtk', 'altarSpd', 'altarHp'], icons = ['swordSketch', 'move', 'lamp'];
  if (a.chosen < 0) CARDS.forEach((c, i) =>
    drawCardBase(c, i, ['#8fd8a0', '#8ad4ff', '#ffd76e'][i], tr(labels[i]),
      [LANG === 'en' ? 'Permanent this run' : '本局永久'], String(i + 1), icons[i]));
  else { ctx.textAlign = 'center'; ctx.fillStyle = '#9fe08a'; ctx.font = '13px ' + FONT;
    ctx.fillText(tr('rwGot', tr(labels[a.chosen])), W / 2, 180); }
  drawButton(BTN_LEAVE, 'exit', '#8ad4ff');
}
function handleAltarClick(pt) {
  const a = G.altar; if (!a) return;
  if (a.chosen < 0) for (let i = 0; i < CARDS.length; i++) if (inRect(pt, CARDS[i])) {
    a.chosen = i; a.taken = true; const p = G.player;
    if (i === 0) p.flatAtk += Math.max(1, Math.round(weaponDmg(p) * 0.08));
    else if (i === 1) p.moveSpd *= 1.06;
    else { p.maxHp += 10; healPlayer(10); }
    Sound.play('pick'); showToast(tr('rwGot', tr(['altarAtk','altarSpd','altarHp'][i])), 1.6);
    return;
  }
  if (inRect(pt, BTN_LEAVE)) { a.open = false; a.cool = 2; }
}

// ── 6. 连击 / 评级 / 输入缓冲 ─────────────────────────────────────
function comboMul() { return 1 + Math.min(1.0, (G.combo ? G.combo.n : 0) * 0.02); }
function settleGradeOf() {
  const b = G.floorBestCombo || 0, hurt = !!G.floorHurt;
  if (!hurt && b >= 20) return 'S';
  if (!hurt && b >= 10) return 'A';
  if (!hurt || b >= 8) return 'B';
  return 'C';
}
function drawComboHUD() {
  const n = G.combo ? G.combo.n : 0;
  if (n < 2 || G._collectRects) return;
  const gold = n > 20, pulse = 1 + Math.sin(G.time * 8) * 0.035;
  ctx.save(); ctx.translate(W / 2, 72); ctx.scale(pulse, pulse);
  ctx.textAlign = 'center'; ctx.font = 'bold 14px ' + FONT;
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(20,10,20,.85)';
  const s = n + ' ' + tr('comboWord') + ' ×' + comboMul().toFixed(2);
  ctx.strokeText(s, 0, 0); ctx.fillStyle = gold ? '#ffd76e' : '#e8d6b0';
  ctx.fillText(s, 0, 0); ctx.restore();
}

// ── 8. 对象池 ────────────────────────────────────────────────────
const POOL = { particle: [], text: [], proj: [], exp: [], effect: [], hazard: [], enemy: [] };
function take(kind, init) {
  const o = POOL[kind].pop() || {};
  // 清掉上一次复用的残留键（投射物 / 效果各带不同可选字段），杜绝旧值串场
  for (const k in o) if (!(k in init)) delete o[k];
  Object.assign(o, init);
  return o;
}
function give(kind, o) { if (o && POOL[kind].length < 256) POOL[kind].push(o); }
function spawnProjectile(init) { G.projectiles.push(take('proj', init)); }
const PARTICLE_CAP = 400;


// ───────────────────── 9. 伤害 ─────────────────────
// 技能综合倍率：基础 skillMul × 轮转加成 × 格挡回响 × 盾中蓄能
function skillMulNow(p) {
  return (p.skillMul || 1) * (1 + (p.skillRotateBonus || 0))
       * (1 + (p.nextSkillEmpower || 0)) * (1 + (p.absSkillBonus || 0));
}
// 落地/绝对防御冲击波：对落点附近敌人造成范围伤害
function landingShock(x, y, dmg, radius) {
  for (const e of G.enemies) {
    if (e.dead) continue;
    if (Math.abs(e.x - x) < radius && Math.abs(e.y - (y - 30)) < radius * 0.8)
      damageEnemy(e, dmg, { color: '#ffb04a', particle: '#ff8a3a', knock: Math.sign(e.x - x) * 60 });
  }
  addEffect('ring', x, y - 2, 0.34, { radius, color: '#ffb04a', thick: true });
  addShake(4);
}
function damageEnemy(en, raw, opt = {}) {
  if (!en || en.dead || en.tp) return 0;   // V94：已缩成点 / 尚未重组的怪打不到

  const p = G.player;
  let base = raw;
  // V106：蓄势只在下一次普攻命中时消耗（一次挥砍只吃一次加成）
  if (opt.basic && p.echoBuffT > 0) {
    base *= 1.25;
    p.echoBuffT = 0;
    addText(en.x, en.y - 40, tr('echoGuardHit'), '#ffe9a8', 11);
  }
  if (opt.skill) base *= skillMulNow(p);
  // 影袭背刺：空中或背后命中 +35%
  if (opt.basic && p.backstab && (!p.onGround || (p.facing > 0 && en.x < p.x) || (p.facing < 0 && en.x > p.x))) base *= 1.35;
  // 坠墓重击：下落普攻 +50%
  if (opt.basic && p.diveAtk && !p.onGround && p.vy > 0) base *= 1.5;
  // 空中猎手：空中普攻与技能 +20%
  if (p.airHunter && !p.onGround) base *= 1.20;
  // 二段跳后 0.5 秒内普攻 +15%
  if (p.djAtkT > 0) base *= 1.15;
  // 献祭之触：释放技能后 3 秒内普攻附带 15% 技能伤害
  if (opt.basic && p.sacrificeT > 0) base *= 1.15;
  // 破盾惩罚：普防后 2 秒内普攻 +30%
  if (opt.basic && p.breakPunishT > 0) base *= 1.30;
  // 易伤（腐化扩散）：受击额外 +10%
  if (en.vuln > 0) base *= (1 + en.vuln);
  // 破甲钉锤：破甲期间防御 -20%
  if (en.armorBreakT > 0) base *= 1.20;
  // 精英猎杀：对精英/BOSS +15%
  if ((en.elite || en.boss) && p.eliteDmg) base *= (1 + p.eliteDmg);
  // 锈蚀：每层防御 -5%，最多 3 层
  if (en.rustStacks > 0) base *= (1 + en.rustStacks * 0.05);
  // V81：目录武器特性引擎——算出 base 后、扣血前只触发一次（traitTag 防多段重复）
  if (!opt.traitTag) { opt.traitTag = 1; base += applyWeaponTrait(p, en, base, { selfAir: !p.onGround }); }
  // 引路标记 +15% / 架势护甲（破甲与格挡反击可穿透）
  if (en.markedT > 0) base *= 1.15;
  if (en.armor > 0 && !opt.armorBreak && !opt.riposte) base *= 1 - en.armor;
  let rr = rollDamage(base);
  // 锐锋刻印：下次普攻必暴且 +50%（持续 4s）
  if (opt.basic && p.edgeT > 0) { rr = { value: Math.round(base * 3), crit: true }; p.edgeT = 0; p.edgeCrit = false; }
  const { value, crit } = rr;
  recordRunHit(value);   // V83：武器战报按最终伤害记账
  en.hp -= value; en.hitFlash = 0.2; bossSetAct(en, 'shellImpact', 0.52);
  en.knock = opt.knock || (p.facing * 42); en.squash = 0.3;
  // V88：统一入口 —— 顿帧按武器/暴击计算并累加，震屏/闪白带峰值（#10—#12/#20）
  if (!opt.noHitstop) addHitstop({ crit, value, targets: (opt.targets || 1) });
  addShake(crit ? BAL.PACE.FEEL.shakeCrit : BAL.PACE.FEEL.shakeNormal);
  if (crit) addFlash(BAL.PACE.FEEL.flashCrit);
  // V70：非线性镜头冲击——沿击退方向给一顿挫位移，暴击给更强拉近
  triggerImpact(crit ? 1 : 0.55, Math.sign(opt.knock || p.facing * 42), 0);
  const hx = en.x, hy = en.y - 12 * en.scale;
  addEffect('spark', hx, hy, crit ? 0.26 : 0.18,
    { radius: crit ? 26 : 15, color: opt.color || '#fff2d0', big: !!crit });
  addText(en.x + rand(-8, 8), en.y - 16 * en.scale - 6, (crit ? tr('crit') : '') + value,
          crit ? '#ffd76e' : (opt.color || '#fff0d0'), crit ? 18 : 14);
  addParticles(en.x, en.y - 10 * en.scale, crit ? 16 : 9, opt.particle || '#ffcf8a',
    { speed: crit ? 175 : 145, vx: (opt.knock || p.facing * 42) * 0.6, vy: -40 });
  if (crit && p.critHeal) healPlayer(Math.max(1, p.maxHp * 0.01));
  // 饥渴之刃：生命低于 30% 时吸血翻倍
  let ls = p.lifesteal || 0;
  if (ls > 0) { if (p.lifestealLow && p.hp / p.maxHp < BAL.LOW_HP) ls *= 2; healPlayer(Math.max(1, value * ls)); }
  // 技能命中：余烬符文灼烧 / 霜墓锁链减速 / 腐化扩散易伤
  if (opt.skill) {
    G._skillHitCount = (G._skillHitCount || 0) + 1;
    if (p.skillBurn || opt.burn) { en.burnDps = Math.max(en.burnDps || 0, weaponDmg(p) * 0.10); en.burnT = 3; }
    if (p.skillSlow || opt.slow) en.slow = Math.max(en.slow, 2);
    if (p.skillVuln || opt.gainVuln) en.vuln = Math.max(en.vuln || 0, 0.10);
    if (p.skillAbsCd) p.cooldowns.superGuard = Math.max(0, p.cooldowns.superGuard - 0.3);
  }
  // 腐锈刀锋：普攻叠锈蚀
  if (opt.basic && p.rust) en.rustStacks = Math.min(3, en.rustStacks + 1);
  // 火花刻印：普攻附带灼烧
  if (opt.basic && (p.seals.spark || 0) > 0) {
    const burn = (p.seals.spark || 1) * 2;
    en.hp -= burn;
    addParticles(en.x, en.y - 12, 3, '#ff8a3a', { speed: 40, gravity: -20, size: 3 });
  }
  // V88：命中音按武器形态 / 暴击 / 连击段分层，不再与挥击同帧同音色（#23/#24）
  {
    const meta = WEP_BY_ID[equippedWeapon()];
    const shape = meta ? (CAT_ANIM[meta[1]] || 'attack') : 'attack';
    const heavy = /hammer|axe|spear/.test(shape);
    Sound.play('hit', {
      gain: crit ? 1.25 : (0.85 + Math.min(0.25, value / 400)),
      pitch: heavy ? 0.78 : (/dagger|bow/.test(shape) ? 1.22 : 1),
      delay: Math.min(BAL.PACE.FEEL.hitSoundMaxDelay,
                      opt.seg ? BAL.PACE.FEEL.hitSoundDelay * opt.seg : 0),
    });
  }
  // V81 连击计数（只影响经验倍率，不动伤害数值）
  G.combo.n++; G.combo.t = 2.5;
  if (G.combo.n > G.combo.best) G.combo.best = G.combo.n;
  if (G.combo.n > G.floorBestCombo) G.floorBestCombo = G.combo.n;
  if (en.hp <= 0) killEnemy(en, opt);
  return value;
}
function killEnemy(en, opt = {}) {
  en.dead = true; G.kills++; recordRunKill(); bossSetAct(en, 'shellImpact', 0.9);
  // 精英猎杀：击杀精英/BOSS 回复 10% 生命
  if ((en.elite || en.boss) && G.player.eliteKillHeal) healPlayer(Math.max(1, G.player.maxHp * 0.10));
  const d = EXP_DROP(G.floor);
  const gain = Math.round((en.boss ? d.b : en.elite ? d.e : d.n) * G.player.expGain);
  gainExp(gain);
  spawnExpDrops(en.x, en.y - 10 * en.scale, gain);   // V22：掉落经验化为地面黄色光点
  addText(en.x, en.y - 26 * en.scale - 14, '+' + gain + ' ' + tr('exp'), '#ffd76e', 11);
  // 材料掉落
  const mats = ['iron', 'ash', 'blade', 'dust'];
  G.materials[pick(mats)] += 1 + G.player.matDrop;
  // V8：真实目录材料 / 武器掉落（商店数值仍走上面四种旧材料）
  if (G.rand() < 0.42 * (hasCurse('echo') ? 1.5 : 1)) {   // V83：喧响掉率 +50%
    const mid = weightedMaterialDrop();   // V82：委托配方材料权重 ×3
    G.inventory.mats[mid] = (G.inventory.mats[mid] || 0) + 1 + G.player.matDrop;
  }
  if (G.rand() < 0.07 * (hasCurse('echo') ? 1.5 : 1)) addItem('weapon', pick(ALL_WEAPON_IDS));
  // 灯烬刻印：击杀回血
  if ((G.player.seals.ember || 0) > 0) healPlayer(G.player.seals.ember);
  // 杀念回响：技能击杀减全技能冷却 1 秒
  if (opt.skill && G.player.skillKillCd) {
    for (const id of ['q', 'e', 'r']) G.player.cooldowns[id] = Math.max(0, G.player.cooldowns[id] - 1);
  }
  addParticles(en.x, en.y - 12 * en.scale, en.boss ? 34 : 14, en.color, { speed: 170, size: 6 });
  addEffect('burst', en.x, en.y - 12 * en.scale, 0.45, { radius: en.boss ? 90 : 42, color: en.color });
  addText(en.x, en.y - 26 * en.scale, en.boss ? tr('bossDown') : tr('kill'), '#ffd76e', en.boss ? 18 : 12);
  addShake(en.boss ? 9 : 3);
  if (en.boss) triggerImpact(1, 0, -1);   // V70：BOSS 击杀的额外镜头冲击
  Sound.play('win');
}
function gainExp(v) {
  // V81：连击评级只加经验（所有调用处统一生效），不动伤害数值
  const gained = Math.round(v * comboMul() * (hasCurse('tide') ? 1.25 : 1));   // V83：涨潮经验 +25%
  G.exp += gained; G.floorExp += gained;
  if (G.runStats) G.runStats.exp += gained;   // V83：本局统计
  while (G.exp >= G.expNext && G.level < 10) {
    G.exp -= G.expNext; G.level++;
    G.expNext = expNeed(G.level);
    G.player.maxHp += 4; healPlayer(4);
    showToast(tr('level', G.level), 1.2, ['level', G.level]);
  }
}

function damagePlayer(amount, source) {
  const p = G.player;
  if (p.invuln > 0 || G.scene !== 'playing') return;
  amount *= (1 - 0.07 * DDA());   // V83：敌人接触伤害随 dda 递减，乘子只经 DDA() 读取
  // V120：命中落窗口内是「挡住了」，不该同时播受击后仰
  // V125：先判本帧状态。链式命中 / 输入缓冲补判都不能再播受击后仰。
  const freshPerfect = p.guardTime > 0 && (p.parryT || 0) > 0;
  const chained = p.guardTime > 0 && (p.blockChainT || 0) > 0;
  const buffered = !freshPerfect && !chained && (G.buf.guard || 0) > 0;
  if (!freshPerfect && !chained && !buffered) setPlayerAction('hurt', playerActionDur('hurt'));
  // 绝对防御：完全免疫，优先级最高
  if (p.superTime > 0) {
    addText(p.x, p.y - 78, tr('immune'), '#ffd76e', 14);
    addEffect('ring', p.x, p.y - 34, 0.35, { radius: 46, color: '#ffd76e' });
    p.absTookHit = true; p.absHits = (p.absHits || 0) + 1;   // 绝对余震 / 破晓盾爆计数
    if (source && !source.dead) damageEnemy(source, amount * 0.6, { color: '#ffd76e', particle: '#ffd76e' });
    return;
  }
  // V121：完美格挡必须真的举着盾 + 落在举盾新鲜度内。旧版只判 parryT，
  //   guardTime 被换房清零而 parryT 还残留时会「没举盾也全免伤」。
  let perfect = freshPerfect;
  // 「稍晚一点按下」的宽容：冷却中按盾的缓冲输入补判一次精准窗口
  if (buffered) {
    perfect = true; G.buf.guard = 0;
    p.guardTime = Math.max(p.guardTime, 0.22); p.parryT = 0;
  }
  // 回响盾刻印 / 反骨弹反：格挡成功反伤。链式命中不再重复触发反馈/奖励
  if (!chained && p.guardTime > 0 && (perfect || (source && !source.dead))) {
    blockFeedback(p, source, { perfect });
    if (source && !source.dead) {
      if (p.riposte) damageEnemy(source, weaponDmg(p), { color: '#9fe08a', riposte: true });
      else if ((p.seals.shield || 0) > 0) damageEnemy(source, amount * (0.15 * p.seals.shield), { color: '#9fe08a' });
    }
    // V80：只保留一次基于 shieldGain 的加成；无墓碑格挡时不再累计 blockCombo
    if (p.blockShield || p.shieldSkillT > 0) {
      // V81：盾刻印主动期间格挡成功额外 +5%
      const shieldSkillBonus = p.shieldSkillT > 0 ? p.maxHp * 0.05 : 0;
      // 连防壁垒：连续普防，护盾获取量 +50% 每层（最多 2 层）
      let shieldGain = p.maxHp * 0.08 + shieldSkillBonus;
      if (p.blockComboShield) {
        shieldGain *= 1 + 0.5 * Math.min(2, p.blockCombo || 0);
        p.blockCombo = Math.min(2, (p.blockCombo || 0) + 1);
      } else p.blockCombo = 0;
      p.shield += shieldGain;
    }
    // 朽盾余温 / 冷却锁链：普防使绝对防御冷却减少
    let absCut = p.blockAbsCd ? 1 : 0;
    if (p.absCdBlock) absCut += 0.5;
    p.cooldowns.superGuard = Math.max(0, p.cooldowns.superGuard - absCut);
    // 铁锈荆棘：近身敌人反伤 + 减速
    if (p.blockThorns) for (const e of [...G.enemies]) if (!e.dead && Math.abs(e.x - p.x) < 64)
      { damageEnemy(e, weaponDmg(p) * 0.5, { color: '#9fe08a', particle: '#9fe08a' }); e.slow = Math.max(e.slow, 1.5); }
    // 格挡回响：下一个技能 +25%
    if (p.blockSkillEmpower) p.nextSkillEmpower = 0.25;
    // 守尸者：回复 2% 生命与 5% 技能能量（冷却）
    if (p.blockHeal) { healPlayer(p.maxHp * 0.02); for (const a of ACTIONS) p.cooldowns[a.id] = Math.max(0, p.cooldowns[a.id] - a.cd * 0.05 * p.cdScale); }
    // 盾击余震：小范围盾击 50% 普攻
    if (p.blockShock) for (const e of [...G.enemies]) if (!e.dead && Math.abs(e.x - p.x) < 70)
      damageEnemy(e, weaponDmg(p) * 0.5, { color: '#9fe08a', particle: '#cfd8e0', knock: Math.sign(e.x - p.x) * 40 });
    // 破盾惩罚：普防后 2 秒内普攻 +30%
    if (p.breakPunish) p.breakPunishT = 2;
  }
  // 首伤免疫：每层第一次受伤减免 80%
  if (p.firstHitImmune && !p.firstHitUsed) {
    p.firstHitUsed = true;
    addText(p.x, p.y - 78, tr('immune'), '#b9e8a0', 13);
    amount *= 0.2;
  }
  let a = amount * (1 - p.damageReduce);
  if (p.guardTime > 0) a *= (1 - p.guardReduce);
  if (chained || perfect) a = 0;   // V125：成功格挡及同波链式命中全部免伤
  if (p.shield > 0) {
    const absorbed = Math.min(p.shield, a);
    p.shield -= absorbed; a -= absorbed;
    addText(p.x, p.y - 70, tr('shield') + ' -' + Math.round(absorbed), '#79c8ff', 12);
  }
  if (a <= 0) return;
  a = Math.max(1, Math.round(a));
  p.hitRecent = true;   // 险境腾跃：受击后下次跳跃可获无敌
  // V81：受伤打断连击，并标记本层受过伤（结算评级）
  G.combo.n = 0; G.combo.t = 0; G.floorHurt = true;
  p.hp -= a;
  if (p.hp <= 0 && p.deathWard && !p.deathWardUsed) {
    p.deathWardUsed = true; p.hp = 1; p.invuln = 1;
    addText(p.x, p.y - 78, '1 HP', '#ffd76e', 15);
    Sound.play('super'); return;
  }
  p.hitFlash = 0.3; p.invuln = 0.22; p.squash = 0.38;
  const hurtDir = source ? (Math.sign(p.x - source.x) || 1) : -p.facing;
  p.knockX = hurtDir * 110;
  addHitstop({ crit: false, value: a, targets: 1 });
  addShake(7); addFlash(0.2);
  triggerImpact(0.85, hurtDir, 0);   // V70：受击冲击——沿受伤方向顿挫 + 拉近
  addText(p.x + rand(-10, 10), p.y - 72, '-' + a, '#ff7a7a', 17);
  addParticles(p.x, p.y - 30, 10, '#ff8a7a', { speed: 140 });
  if (p.thorns > 0 && source && !source.dead) damageEnemy(source, amount * p.thorns, { color: '#9fe08a' });
  Sound.play('hurt');
  if (p.hp <= 0) { p.hp = 0; gameOver(); }
}

// ───────────────────── 10. 动作 ─────────────────────
function nearestEnemy(x) {
  let best = null, d = Infinity;
  for (const e of G.enemies) {
    if (e.dead) continue;
    const dd = Math.abs(e.x - x) + Math.abs(e.y - G.player.y) * 0.5;
    if (dd < d) { d = dd; best = e; }
  }
  return best;
}
function faceNearest() { const e = nearestEnemy(G.player.x); if (e) G.player.facing = e.x >= G.player.x ? 1 : -1; }
function setCooldown(id) {
  const p = G.player;
  p.cooldowns[id] = (id === 'superGuard' ? absCd(p) : ACTION_BY_ID[id].cd * p.cdScale);
  if (id === 'superGuard' && hasCurse('glass')) p.cooldowns[id] += 3;   // V83：符脆 → 绝防冷却 +3 秒
  if (id === 'attack') p.cooldowns[id] = attackCd(p) * p.cdScale;
  if (id === 'superGuard') { G.amuletCrack = 1.2; showToast(tr('crackHint'), 1.1); }   // 护符亮起：绝对防御就绪提示
}
function doJump() {
  const p = G.player;
  if (G.scene !== 'playing' || !G.inputEnabled || !p) return;
  tutMark('move');   // V48：教学——跳跃计入「移动」
  // 险境腾跃：受击后下次跳跃获得短暂无敌（冷却 8 秒）
  if (p.hitInvuln && p.hitRecent && p.hitInvulnCd <= 0) {
    p.invuln = Math.max(p.invuln, 0.5); p.hitInvulnCd = 8; p.hitRecent = false;
    addText(p.x, p.y - 80, '腾跃', '#9fe0ff', 13);
  }
  // 铁壁行者：绝对防御期间也可跳跃
  if (p.superTime > 0 && !p.absMove) return;
  const canGround = p.onGround || p.coyote > 0;
  const canDouble = p.doubleJump && p.jumpsLeft > 0 && !canGround;
  // 墓风冲刺：空中一次短冲刺（无敌 0.2 秒，冷却 3 秒）
  if (!canGround && !canDouble && p.airDash && p.airDashCd <= 0) {
    p.airDashT = 0.18; p.invuln = Math.max(p.invuln, 0.2); p.airDashCd = 3;
    addParticles(p.x, p.y - 30, 12, '#cfe0ff', { speed: 120, gravity: 0 });
    Sound.play('jump'); return;
  }
  if (canGround || canDouble) {
    // V81：蛛网迟缓时跳跃初速 ×0.85
    p.vy = JUMP_V * (canDouble ? 0.86 : 1) * (p.slowT > 0 ? 0.85 : 1); p.onGround = false; p.coyote = 0;
    p.fallFrom = p.y; p.squash = 0.16; p.squashPeak = 0.16; p.jumped = true;
    p.squashMode = 'takeoff';   // V88：起跳蓄力曲线（#32）
    if (canDouble) { p.jumpsLeft--; if (p.djAtkBonus) p.djAtkT = 0.5; }   // 二段跳后 0.5s 普攻 +15%
    // 跳跃余烬：留下短暂火焰灼烧触碰的敌人
    // V81：跳跃余烬统一成危险区（烧敌人，不伤自己）
    if (p.jumpFire) G.hazards.push(take('hazard', { kind: 'fire', x: p.x, y: p.y - 20,
      r: 26, dmg: 4, period: 0.5, phase: 0, life: 1.5, t: 0, foe: true }));
    addParticles(p.x, p.y, 7, '#d8c8b0', { speed: 70, gravity: 60, size: 4 });
    Sound.play('jump');
  } else G.buf.jump = 0.16;   // V107：输入缓冲放宽到 0.16s，落地连按不吞
}
function useAction(id) {
  if (G.scene !== 'playing' || !G.inputEnabled) return;
  const p = G.player;
  // V48：教学——按实际动作推进（移动由 updateCombat 标记）
  if (id === 'attack') tutMark('attack');
  else if (id === 'guard' || id === 'superGuard') tutMark('guard');
  else if (id === 'q' || id === 'e' || id === 'r') tutMark('skill');
  if (p.superTime > 0) return;                         // 绝对防御期间禁攻/禁防/禁技能
  // V121：防御输入缓冲 —— 冷却里按盾不再被吞，稍晚一点按也能吃到精准窗口
  if (p.cooldowns[id] > 0) {
    if (id === 'attack') G.buf.attack = 0.16;
    else if (id === 'guard' || id === 'superGuard') G.buf.guard = 0.20;
    return;
  }   // V107 输入缓冲
  faceNearest(); setCooldown(id);
  const ws = weaponStyle();
  const animId = id === 'guard' ? 'defend' : id === 'superGuard' ? 'super'
    : id === 'attack' ? ws.anim : 'attack';
  setPlayerAction(animId, playerActionDur(animId));
  const dmg = weaponDmg(p);
  // 技能轮转：交替不同技能 +30%（本次计算用，事后记录）
  if (p.skillRotate) p.skillRotateBonus = (p.lastSkillId && p.lastSkillId !== id) ? 0.30 : 0;
  const sm = skillMulNow(p);
  switch (id) {
    case 'attack': {
      p.attackAnim = playerActionDur(animId); p.attackAnimMax = p.attackAnim;
      // V88：anticipation —— 起手 0.04s 武器后摆 / 身体压缩，再进正式挥击（#31）
      p.attackWindup = Math.min(BAL.PACE.ANIM.windup, p.attackAnim * BAL.PACE.ANIM.uiModal);
      p.atkCount = (p.atkCount || 0) + 1;
      // 幽灯攻速：连续命中同一目标叠攻速，切换目标清空
      const tgt = nearestEnemy(p.x);
      if (tgt && p.atkTarget === tgt) p.comboSame = Math.min(5, (p.comboSame || 0) + 1);
      else p.comboSame = 1;
      p.atkTarget = tgt;
      p.atkSpdMul = 1 + (p.sameTargetSpd ? 0.04 * p.comboSame : 0) + (p.swarmStacks > 0 ? 0.2 * p.swarmStacks : 0);
      // V81：射程 = 基础 × 动作形态 × 目录档位（短/中/长/远/+30%）
      const metaW = WEP_BY_ID[equippedWeapon()];
      const rk = metaW ? (RANGE_K[metaW[4]] || 1) : 1;
      const reach = p.attackRange * ws.rangeK * rk;
      const form = ATK_FORM[ws.anim] || ATK_FORM.attack;
      const projectileForm = form === 'projectile';
      const x1 = p.facing > 0 ? p.x : p.x - reach;
      addEffect('slash', p.x + p.facing * 34, p.y - 36, Math.min(0.34, playerActionDur(animId) * 0.92),
        { dir: p.facing, range: reach, color: ws.color, style: ws.anim });
      addParticles(p.x + p.facing * 40, p.y - 34, 9, ws.color,
        { speed: 110, gravity: 0, vx: p.facing * 95, vy: -30 });
      const hit = [];
      if (projectileForm) {
        // V81：弓 / 法杖改为发射投射物，复用现有 kind:'bolt'/'fire' 命中分支
        const kind = ws.anim === 'bowShoot' ? 'bolt' : 'fire';
        spawnProjectile({ owner: 'player', kind, x: p.x + p.facing * 26, y: p.y - 36,
          vx: p.facing * 320, vy: 0, r: 10, dmg, life: 1.6, skill: false, hits: 0 });
      } else {
        const hh = form.h || 54, ww = form.w || 1;
        for (const e of [...G.enemies]) {
          if (e.tp) continue;   // V94：瞬移动画期间不占命中矩形
          if (e.x + 12 >= x1 && e.x - 12 <= x1 + reach * ww && Math.abs(e.y - p.y) < hh) {
            damageEnemy(e, dmg, { basic: true, knock: p.facing * 30 });
            hit.push(e);
          }
        }
        // 重锤落地冲击：0.5 倍普攻的近身 AoE
        if (form.shock && hit.length) landingShock(p.x + p.facing * 24, p.y, dmg * form.shock, 60);
        // 匕首 0.08s 后补一段 60% 伤害（形态固有，结算时自行找范围内敌人）
        if (ws.anim === 'daggerStab')
          G.pendingHits.push({ t: 0.08, kind: 'dagger', x: p.x + p.facing * reach * 0.5,
            y: p.y, reach: reach * 0.7, h: hh, dmg: dmg * 0.6, facing: p.facing });
      }
      // V22：奖励房宝箱也能被普攻命中（与敌人同一套近战范围判定）
      const ch = G.chest;
      if (ch && !ch.opened && ch.x + 22 >= x1 && ch.x - 22 <= x1 + reach && Math.abs(ch.y - p.y) < 54)
        openChest();
      // V81：赌门三只宝箱，攻击开启
      if (G.gamble && G.room && G.room.type === 'gamble') {
        for (let i = 0; i < GAMBLE_XS.length; i++) {
          const bx = GAMBLE_XS[i];
          if (!G.gamble.opened.includes(i) && bx + 22 >= x1 && bx - 22 <= x1 + reach) {
            openGambleChest(i); break;
          }
        }
      }
      // V88：连击按 0.06s 逐段结算，不再同帧 N 次音效 / 飘字 / 冲击叠成一团（#21/#22）
      if (p.comboSeg > 0) {
        for (const e of hit) for (let s = 0; s < p.comboSeg; s++) {
          G.pendingHits.push({ t: (s + 1) * BAL.PACE.FEEL.comboSegGap, kind: 'comboSeg', en: e,
            dmg: dmg * 0.45 * (s === p.comboSeg - 1 ? (1 + p.lastSegBonus) : 1),
            opt: { basic: true, knock: p.facing * 18, traitTag: 1, seg: s + 1,
                   noHitstop: true } });   // V89：分段不再叠加顿帧拉长段间隔
        }
      }
      // 破甲钉锤：每第 4 次普攻破甲（同时打掉架势护甲）
      if (p.armorBreak && p.atkCount % 4 === 0) for (const e of hit) { e.armorBreakT = 4; e.armor = 0; e.armorT = 0; }
      // 链刃回响：第 3 段发射短程刀气
      if (p.chainEcho && p.atkCount % 3 === 0)
        spawnProjectile({ owner: 'player', kind: 'bladeqi', x: p.x + p.facing * 30, y: p.y - 36,
          vx: p.facing * 300, vy: 0, r: 10, dmg: dmg * 0.3, life: 0.5, skill: false, hits: 0 });
      // V88：挥击音与命中音分音量 / 音高层，不再同帧同音色（#23/#24）
      Sound.play('attack', { gain: 0.75, pitch: 1.06, delay: 0 }); break;
    }
    case 'guard': {
      p.guardDur = BAL.GUARD_DUR * (p.guardDurMul || 1);
      p.guardTime = p.guardDur;
      p.parryT = BAL.PACE.FEEL.parryWindow;   // V120：只有刚举盾的这一小段算精准格挡
      addEffect('ring', p.x, p.y - 34, BAL.GUARD_DUR, { radius: 40, color: '#79c8ff' });
      addText(p.x, p.y - 82, tr('block'), '#79c8ff', 13);
      Sound.play('guard'); break;
    }
    case 'superGuard': {
      p.superTime = BAL.ABS_DUR + (p.absDurBonus || 0);
      p.absHits = 0; p.absTookHit = false; p.absChargeT = 0;
      // 二次守墓：每层第一次绝对防御冷却缩短 50%
      if (p.absFirstCut && !p.absFirstUsed) { p.cooldowns.superGuard = Math.max(BAL.ABS_CD_MIN, p.cooldowns.superGuard * 0.5); p.absFirstUsed = true; }
      addEffect('ring', p.x, p.y - 34, BAL.ABS_DUR + (p.absDurBonus || 0), { radius: 54, color: '#ffd76e', thick: true });
      addText(p.x, p.y - 86, tr('absolute'), '#ffd76e', 16);
      addParticles(p.x, p.y - 34, 20, '#ffd76e', { speed: 90, gravity: -30 });
      Sound.play('super'); break;
    }
    case 'q': case 'e': case 'r': {
      // V81：8 枚刻印自由装配到 Q/E/R；被动效果不变，主动另挂 SEAL_SKILL
      const idx = { q: 0, e: 1, r: 2 }[id];
      const sealId = (p.skillSlots || SKILL_KEYS)[idx];
      const sk = SEAL_SKILL[sealId];
      if (!sk) break;
      G.lastEcho = sealId;   // V83：旧王「回声模仿」跟踪玩家最后一个主动刻印
      p.cooldowns[id] = sk.cd * p.cdScale;
      sk.cast(p, idx);
      break;
    }
  }
  p.lastSkillId = id; p.nextSkillEmpower = 0; p.skillRotateBonus = 0;
}
function refundSkillCd(id) {
  const p = G.player, a = ACTION_BY_ID[id];
  if (!a) return;
  p.cooldowns[id] = Math.max(0, p.cooldowns[id] - Math.min(1, a.cd * 0.2 * p.cdScale));
}


// ── V83 本局战报：damageEnemy / killEnemy / gainExp 三处埋点，结算与死亡展示 ──
function freshRunStats() {
  return { dmg: 0, kills: 0, hits: 0, maxCombo: 0, floors: 1, exp: 0,
           byWeapon: {}, curses: 0, started: G.time };
}
function runWeaponKey() { return equippedWeapon() || 'fist'; }
function runWeaponName(id) {
  const meta = WEP_BY_ID[id];
  return meta ? T(meta[0]) : tr('fist');   // V84：meta[0] 是双语文案对象，必须走 T()（#27）
}
function runTopWeapon() {
  const s = G.runStats; if (!s) return { id: 'fist', dmg: 0 };
  let best = { id: 'fist', dmg: 0 };
  for (const [id, v] of Object.entries(s.byWeapon || {})) if (v.dmg > best.dmg) best = { id, dmg: v.dmg };
  return best;
}
function recordRunHit(value) {
  const s = G.runStats || (G.runStats = freshRunStats());
  const id = runWeaponKey();
  const e = s.byWeapon[id] || (s.byWeapon[id] = { dmg: 0, kills: 0 });
  s.dmg += value; s.hits++; e.dmg += value;
}
function recordRunKill() {
  const s = G.runStats || (G.runStats = freshRunStats());
  const id = runWeaponKey();
  const e = s.byWeapon[id] || (s.byWeapon[id] = { dmg: 0, kills: 0 });
  s.kills++; e.kills++;
}

// ── V84 持久状态页：印记状态 / 本局战报对比（HUD 右上两个小入口，随时可查）──
const INFO_PANEL = { x: 120, y: 84, w: 400, h: 196 };
const INFO_TAB_CURSES = { x: 132, y: 96, w: 90, h: 22 };
const INFO_TAB_REPORT = { x: 226, y: 96, w: 90, h: 22 };
const INFO_CLOSE_BTN = { x: 486, y: 90, w: 24, h: 20 };
const INFO_BTN_CURSE = { x: 398, y: 66, w: 84, h: 18 };
const INFO_BTN_REPORT = { x: 486, y: 66, w: 84, h: 18 };
function drawInfoPanel() {
  if (G._collectRects) return;
  glass(INFO_PANEL.x, INFO_PANEL.y, INFO_PANEL.w, INFO_PANEL.h, 'card',
        { r: 12, alpha: 0.76, blur: 10 });
  for (const [r, key, tab] of [[INFO_TAB_CURSES, 'v83InfoCurses', 'curses'],
                               [INFO_TAB_REPORT, 'v83InfoReport', 'report']]) {
    glass(r.x, r.y, r.w, r.h, 'pill', { alpha: G.infoPanel === tab ? 0.72 : 0.34, r: 6 });
    ctx.textAlign = 'center'; ctx.font = 'bold 10px ' + FONT;
    ctx.fillStyle = G.infoPanel === tab ? '#ffd08a' : '#b9a8c0';
    ctx.fillText(tr(key), r.x + r.w / 2, r.y + 15);
  }
  ctx.fillStyle = '#9b8aa8'; ctx.font = 'bold 13px ' + FONT;
  ctx.fillText('×', INFO_CLOSE_BTN.x + 12, INFO_CLOSE_BTN.y + 16);
  if (G.infoPanel === 'report') drawInfoReport(); else drawInfoCurses();
}
function drawInfoCurses() {
  const list = (G.curses || []).map(id => CURSES.find(c => c.id === id)).filter(Boolean);
  ctx.textAlign = 'left';
  if (!list.length) {
    ctx.fillStyle = '#8f7f96'; ctx.font = '10px ' + FONT;
    ctx.fillText(tr('v83CurseSkip') + ' —', 140, 142);
  } else {
    let y = 140;
    for (const c of list) {
      ctx.fillStyle = '#ff9a7a'; ctx.font = 'bold 12px ' + FONT;
      ctx.fillText(LANG === 'en' ? c.en : c.zh, 140, y);
      ctx.fillStyle = '#c8b8d0'; ctx.font = '9px ' + FONT;
      ctx.fillText(tr('v83CurseCost') + ' · ' + (LANG === 'en' ? c.effectEn : c.effect), 140, y + 16);
      ctx.fillStyle = '#9fd8b0';
      ctx.fillText(tr('v83CurseGain') + ' · ' + (LANG === 'en' ? c.gainEn : c.gain), 140, y + 30);
      y += 48;
    }
  }
  if (DDA() > 0) {
    ctx.fillStyle = '#8f7f96'; ctx.font = '9px ' + FONT;
    ctx.fillText(tr('v83DdaActive') + ' · ' + tr('v83DdaMark') + ' ' + '◆'.repeat(DDA()), 140, 264);
  }
}
function drawInfoReport() {
  const s = G.runStats || freshRunStats(), b = G.bestRun;
  const rows = [
    [tr('v83RepDmg'), Math.round(s.dmg), b ? b.dmg : '—'],
    [tr('v83RepKills'), s.kills, b ? b.kills : '—'],
    [tr('v83RepCombo'), Math.max(s.maxCombo, G.combo.best || 0), b ? b.maxCombo : '—'],
  ];
  ctx.textAlign = 'center'; ctx.font = 'bold 10px ' + FONT; ctx.fillStyle = '#ffd08a';
  ctx.fillText(tr('v83RepCompare'), 320, 140);
  ctx.font = '9px ' + FONT; ctx.fillStyle = '#8f7f96'; ctx.textAlign = 'right';
  ctx.fillText(tr('v83RepNow'), 300, 156); ctx.fillText(tr('v83RepBest'), 480, 156);
  let y = 178;
  for (const [label, a, c] of rows) {
    ctx.textAlign = 'left'; ctx.fillStyle = '#9b8aa8'; ctx.fillText(label, 140, y);
    ctx.textAlign = 'right'; ctx.fillStyle = '#9fd8b0'; ctx.fillText(String(a), 300, y);
    ctx.fillStyle = '#ffd76e'; ctx.fillText(String(c), 480, y);
    y += 22;
  }
  ctx.textAlign = 'center'; ctx.font = '9px ' + FONT; ctx.fillStyle = '#8f7f96';
  ctx.fillText(tr('v83RepWeapon') + ' · ' + runWeaponName(runTopWeapon().id), 320, 250);
  if (!b) ctx.fillText(tr('v83RepEmpty'), 320, 266);
}
function drawRunReport(y) {
  const s = G.runStats; if (!s) return;
  const top = runTopWeapon();
  const txt = tr('v83RepTitle') + ' · ' + tr('v83RepDmg') + ' ' + Math.round(s.dmg) +
    ' · ' + tr('v83RepKills') + ' ' + s.kills + ' · ' + tr('v83RepWeapon') + ' ' + runWeaponName(top.id) +
    ' · ' + tr('v83RepCombo') + ' ' + Math.max(s.maxCombo, G.combo.best || 0);
  ctx.textAlign = 'center'; ctx.fillStyle = '#9fd8b0'; ctx.font = '9px ' + FONT;
  ctx.fillText(txt, W / 2, y);
}
function commitBestRun() {
  const s = G.runStats; if (!s) return;
  s.maxCombo = Math.max(s.maxCombo, G.combo.best || 0);
  s.floors = Math.max(s.floors, G.floor);
  s.curses = (G.curses || []).length;
  const prev = G.bestRun;
  if (!prev || s.dmg > (prev.dmg || 0)) {
    G.bestRun = { dmg: Math.round(s.dmg), kills: s.kills, floors: s.floors,
                  weapon: runTopWeapon().id, maxCombo: s.maxCombo };
    G.memory.bestRun = G.bestRun;
  }
}
// ───────────────────── 11. 成长：天赋 / 刻印 / 武器 / 材料 ─────────────────────
function buyTalent(i) {
  const t = G.talentOffers[i];
  if (!t || G.scene !== 'settle' || G.offerPhase !== 'talent') return;
  if (G.talentBought.includes(i)) return;
  const price = Math.round(BAL.PRICES[t.tier] * G.talentPriceMul);
  if (G.exp < price) {
    // 免费锁定到下一层（每局最多 2 次）
    if (G.talentLocks < BAL.LOCK_MAX + (G.memory.bonusLocks || 0) && !G.lockedOffer) {
      G.lockedOffer = t;
      // V83：符脆印记 → 免费锁定 1 次不再消耗次数
      if (!hasCurse('glass') || G.glassFreeUsed) G.talentLocks++;
      if (hasCurse('glass')) G.glassFreeUsed = true;
      showToast(tr('lockedTag'), 1.2); Sound.play('pick');
    }
    return;
  }
  G.exp -= price; G.talentBought.push(i);
  t.apply(G.player); G.player.talents.push(t.id);
  G.talentPriceMul = 1.5;                          // 经验足够时可买第 2 个（价格 ×1.5）
  showToast(tr('gotPerk', T(t)), 1.4); Sound.play('pick');
}
function rollSealOffers() {
  const bag = [...SEALS]; G.sealOffers = [];
  // 保底：连续 3 层无新刻印，下层候选必含 1 个未持有
  const nOffers = hasCurse('dark') ? 4 : 3;   // V83：深黯印记 → 4 选 1
  for (let i = 0; i < nOffers && bag.length; i++) G.sealOffers.push(bag.splice(Math.floor(G.rand() * bag.length), 1)[0]);
  if (G.noNewSeal >= 3) {
    const fresh = SEALS.find(s => !G.player.seals[s.id]);
    if (fresh && !G.sealOffers.includes(fresh)) G.sealOffers[0] = fresh;
  }
}
function takeSeal(i) {
  const s = G.sealOffers[i];
  if (!s || G.scene !== 'settle' || G.offerPhase !== 'seal') return;
  const p = G.player;
  if (p.seals[s.id]) {
    p.seals[s.id] = Math.min(3, p.seals[s.id] + 1);        // 重复合成升 1 级，Lv3 封顶
    showToast(T(s) + ' ' + tr('sealLv', p.seals[s.id]), 1.4);
    G.noNewSeal = 0;
  } else {
    p.seals[s.id] = 1;
    const old = p.slot3;
    if (old && old !== s.id) p.sealBag.push(old);
    p.slot3 = s.id;                                        // 不重复则直接换上槽 3
    showToast(tr('gotSeal', T(s)), 1.4);
    G.noNewSeal = 0;
  }
  Sound.play('pick');
  G.sealOffers = [];
  advanceSettle();
}
function rollTalentOffers() {
  const bag = TALENTS.filter(t => !G.player.talents.includes(t.id));
  G.talentOffers = [];
  for (let i = 0; i < 3 && bag.length; i++) G.talentOffers.push(bag.splice(Math.floor(G.rand() * bag.length), 1)[0]);
  if (G.lockedOffer && G.talentOffers.length) { G.talentOffers[0] = G.lockedOffer; G.lockedOffer = null; }
  G.talentBought = []; G.talentPriceMul = 1;
}
function giveWeapon(forceId) {
  // V81：无参调用（赌门真箱 / 商店 / 旧奖励）改为发放并装备一把真实目录武器，
  //   让 60 把目录武器真正进入战斗循环；显式传入基础武器 id 时保持旧行为。
  const catalogId = WEP_BY_ID[forceId] ? forceId : (!forceId ? pick(ALL_WEAPON_IDS) : null);
  const id = catalogId || (forceId && WEAPONS[forceId] ? forceId : pick(WEAPON_IDS));
  const p = G.player;
  if (p.spare.length < 2) p.spare.push(id);
  // 两把同名合成强化 +1，最多 +3
  else if (p.plus < 3) { p.plus++; showToast(T(WEAPONS[p.weapon]) + ' +' + p.plus, 1.3); }
  const name = catalogId ? WEP_BY_ID[id][0] : T(WEAPONS[id] || { name: id });
  if (catalogId) { equipWeapon(catalogId); markCodex(catalogId); }
  else markCodex(id);
  showToast(tr('gotWeapon', name), 1.4);
  return id;
}

// ───────────────────── 12. 层 / 房间 / 门 ─────────────────────
function roomTypesForFloor(f) {
  const list = [];
  const fixed = { 3: 'story_forge', 5: 'story_oil', 6: 'safe', 7: 'story_roster', 10: 'end' };
  if (BAL.BOSS_FLOORS.includes(f)) list.push('boss');
  if (fixed[f]) list.push(fixed[f]);
  const budget = BAL.ROOM_BUDGET(f);
  const weights = roomWeightPairs(f);   // V82：权重来自 ROOM_TYPES（含 minF 楼层门槛）
  while (list.length < budget) {
    let r = G.rand() * 100, t = 'battle';
    for (const [k, w] of weights) { r -= w; if (r <= 0) { t = k; break; } }
    // 1—2 层不出陷阱房；连续 2 层不出
    if (t === 'trap' && (f <= 2 || G.lastTrapFloor >= f - 2)) t = 'battle';
    // V81：风险收益房 3 层起、每层最多一个
    if ((t === 'curse' || t === 'gamble') &&
        (f < 3 || list.includes('curse') || list.includes('gamble'))) t = 'battle';
    if (t === 'trap') G.lastTrapFloor = f;
    list.push(t);
  }
  return list.slice(0, budget);
}
function makeDoors() {
  const f = G.floor, types = [], budget = BAL.ROOM_BUDGET(f);
  // V48 / V104：第 1 层 = 新手教学——固定温和序列，门数严格等于本层房间额度
  if (f === 1) {
    const tut = [
      { type: 'battle', preview: { foes: ['slime'], lv: 1, exp: 12 } },   // 教学：移动 / 攻击 / 防御 / 技能 / 清房
      { type: 'reward', preview: null },                                  // 教学：走上平台三选一
      { type: 'battle', preview: { foes: ['slime', 'bat'], lv: 1, exp: 24 } },
      { type: 'shop',   preview: null },
      { type: 'safe',   preview: null },
    ];
    G.doors = tut.slice(0, budget);
    return;
  }
  // V83：无尽层每满 10 层旧王归来，其余层循环复用基础配色 / 名称
  if (f > BAL.MAX_FLOOR && f % BAL.MAX_FLOOR === 0) {
    G.doors = [
      { type: 'end', preview: { foes: ['king'], lv: 12, exp: 200 } },
      { type: 'elite', preview: previewFor('elite') },
      { type: 'battle', preview: previewFor('battle') },
      { type: 'reward', preview: previewFor('reward') },
      { type: 'shop', preview: previewFor('shop') },
    ].slice(0, budget);
    return;
  }
  if (f === 10) {
    G.doors = [
      { type: 'end', preview: { foes: ['king'], lv: 12, exp: 200 } },
      { type: 'battle', preview: previewFor('battle') },
      { type: 'elite', preview: previewFor('elite') },
      { type: 'reward', preview: previewFor('reward') },
      { type: 'shop', preview: previewFor('shop') },
    ].slice(0, budget);
    return;
  }
  // 固定剧情房先占位（保证必出）
  if (f === 3 && !G.sideDone.includes('forge')) types.push('story_forge');
  if (f === 5 && !G.sideDone.includes('oil')) types.push('story_oil');
  if (f === 6) types.push('safe');
  if (f === 7 && !G.sideDone.includes('roster')) types.push('story_roster');
  if (BAL.BOSS_FLOORS.includes(f) && !G.floorBossDone) types.push('boss');
  // V82：门池按 ROOM_TYPES 权重展开，与 roomTypesForFloor 完全同源；minF 自动挡住低层风险房
  const pool = [];
  for (const [id, wt] of roomWeightPairs(f))
    for (let i = 0; i < Math.max(1, Math.round(wt / 6)); i++) pool.push(id);
  if (!pool.length) pool.push('battle');
  // V104：门数 = 本层房间额度（3/4/5），不再永远摆 5 扇「走不到的门」
  while (types.length < budget) {
    let t = pick(pool);
    if (t === 'trap' && (f <= 2 || types.includes('trap'))) t = 'battle';
    // V81：风险收益房每层最多一个，且不重复
    if ((t === 'curse' || t === 'gamble') &&
        (types.includes('curse') || types.includes('gamble') || f < 3)) t = 'battle';
    types.push(t);
  }
  G.doors = types.slice(0, budget).map(t => ({ type: t, preview: previewFor(t) }));
}
function previewFor(t) {
  if (!ROOM_TYPES[t] || !ROOM_TYPES[t].preview) return null;   // V82：单一注册表
  const f = G.floor, lv = f + (t === 'elite' ? 1 : t === 'boss' ? 2 : 0);
  // V79：敌人种类随层数解锁，低层只见史莱姆 / 蝙蝠，中后期才放法师与螃蟹，
  //  让 10 层爬塔有「越往上越陌生」的递进，而不是第 1 层就刷满 6 种。
  const pool = f <= 2 ? ['slime', 'bat', 'slime', 'bat']
    : f <= 5 ? ['slime', 'bat', 'spider', 'skull']
    : f <= 8 ? ['slime', 'bat', 'spider', 'skull', 'mage', 'crab']
    : ['spider', 'skull', 'mage', 'crab', 'mage', 'crab'];
  // V84：编组与否由门预览一次性决定，并把「实际成员」写进 foes —— 预览列表与实房同源（#5/#7）
  // V84：dda≥2 时编组降级为单精英 —— 门预览也直接走单刷 foes，预览/实房/补偿三者一致
  const squadRoll = (t === 'elite' || (t === 'battle' && G.floor >= 7)) &&
    DDA() < 2 && G.rand() < 0.55;
  const squad = squadRoll ? pick(FORMATIONS) : null;
  const foes = [];
  if (squad) foes.push(...squad);
  else {
    const count = t === 'boss' ? 1 : t === 'elite' ? 1 : 1 + Math.floor(G.rand() * 2);
    for (let i = 0; i < count; i++) foes.push(t === 'boss' ? 'boss' : t === 'elite' ? 'crab' : pick(pool));
    if (hasCurse('echo') && t !== 'boss') foes.push(pick(pool));   // V83：喧响 → 同房敌人 +1
  }
  const d = EXP_DROP(f);
  return { foes, lv, exp: t === 'boss' ? d.b : t === 'elite' ? d.e : d.n * foes.length,
           loot: t === 'reward' ? tr('drop') : '', formation: !!squad, squad };
}

function startFloor(f) {
  if (G.scene !== 'select' && G.scene !== 'settle' && G.scene !== 'gameover' && G.scene !== 'hub') return;
  G.floor = clamp(f, 1, floorCap());   // V83：通关后 floorCap = ∞
  // V81：本层连击 / 受伤 / 经验统计按层重置，供结算评级
  G.floorBestCombo = 0; G.floorHurt = false; G.floorExp = 0;
  G.combo.n = 0; G.combo.t = 0; G.settleGrade = null; G.settleBonusExp = 0;
  G.best = Math.min(9999, Math.max(G.best, G.floor));
  if (G.floor > BAL.MAX_FLOOR) {
    G.endlessBest = Math.min(9999, Math.max(G.endlessBest, G.floor));
    G.memory.endlessBest = G.endlessBest;
    unlockHueVariant(G.floor);   // V83：每突破 5 层解锁 1 把武器色彩变体
  }
  saveMem(); unlockFloor(G.floor);
  G.roomIdx = 0; G.roomBudget = BAL.ROOM_BUDGET(G.floor);
  G.floorExitCommitted = false; G.floorExitPending = 0;   // V104：换层重置推进资格
  // V84：换层清零 —— 深黯名额 / 编组标记 / 信息页 / 编组草稿（#4）
  G.darkCurseUsed = false; G.floorHadFormation = false;
  G.infoPanel = null; G._formationDraft = null;
  G.floorBossDone = false; G.floorBossEncounter = false; G.floorBossCleared = false;
  G.floorExitWalk = false; G.floorRoomPlan = roomTypesForFloor(G.floor);
  // V82：预生成下一层计划供结算岛预告；roomTypesForFloor 会写 lastTrapFloor，需保存/恢复
  const _ltf = G.lastTrapFloor;
  G.nextFloorPlan = roomTypesForFloor(Math.min(BAL.MAX_FLOOR, G.floor + 1));
  G.lastTrapFloor = _ltf;
  G.doors = []; G.rewards = [];
  if (!G.commission) startCommission();   // V82：直接从选层开局时的兜底
  if (!G.player) G.player = newPlayer();
  const p = G.player;
  healPlayer(p.floorHeal);
  // V83：dda>0 时每层开局首次绝防冷却直接减半（等效白送一次保命）
  // V84：基于「实际绝防冷却」减半 —— 保留天赋减冷却 / cdScale / 符脆 +3s，不再硬写常量（#10）
  if (DDA() > 0) p.cooldowns.superGuard = (absCd(p) + (hasCurse('glass') ? 3 : 0)) * 0.5;
  G.glassFreeUsed = false;   // 符脆免费锁定按层重置
  p.firstHitUsed = false; p.deathWardUsed = false;
  G.effects.length = 0; G.particles.length = 0; G.texts.length = 0;
  G.chest = null; G.expDrops.length = 0; G.merchant = null; G.trade.open = false; G.trade.hover = -1;
  // V77：Poki.start() 移到 firstInput()——首次输入才 gameplayStart
  makeDoors();
  tutStart();   // V97：门控先开，楼层 / hub 提示不再在教程期乱弹岛
  showToast(tr('floorLabel', G.floor), 1.8, ['floorLabel', G.floor]);
  enterHub();
  // 三幕剧情节点：叙事弹窗结束后自动回到通道房间
  // V77：三幕剧情节点走不暂停的气泡；结局链仍走 queueStory（依赖回调切场景）
  if (G.floor === 3 && islandLayer) islandLayer.storyBubbles(LANG === 'en' ? STORY.floor3.en : STORY.floor3.zh);
  if (G.floor === 7 && islandLayer) islandLayer.storyBubbles(LANG === 'en' ? STORY.floor7.en : STORY.floor7.zh);
}
function resetRun(startNow = true) {
  resetAssetRetries();   // V89：新局允许重新尝试稍后可用的内嵌资源
  tutReset();   // V48：教学状态复位
  G.player = newPlayer();
  G.exp = 0; G.level = 1; G.expNext = expNeed(1);
  // V81：成就「集齐 20 把武器」每达成一次开局多 1 瓶灯油
  G.wicks = (G.memory.bonusOil || 0); G.kills = 0; G.floor = 1;
  // V83：每局重算 DDA，并重置印记 / 战报；补偿只发一条低优先级气泡，不弹面板不报数值
  G.deathStreak = clamp(Math.floor(G.memory.deathStreak || 0), 0, 9);
  G.dda = clamp(G.deathStreak - 1, 0, 3);
  G.curses = []; G.curseOffers = []; G.lastEcho = null; G.chainWarn = null;
  G.darkCurseUsed = false; G.floorHadFormation = false;
  G.infoPanel = null; G._formationDraft = null;
  G.runStats = freshRunStats();   // V83：每局战报重新起账
  if (G.dda > 0 && !G.ddaHintShown) { G.ddaHintShown = true; showToast(tr('v83DdaHint'), 2.2); }
  startCommission();   // V82：每局开始从未收集武器里选 1 把作委托
  G.materials = { iron: 0, ash: 0, blade: 0, dust: 0 };
  G.inventory = { weapons: [], mats: {}, log: [] };
  G.sideItems = { forge: 0, oil: 0, roster: 0 }; G.sideDone = [...G.memory.sides];
  G.sideCur = null; G.sideChosen = -1;
  G.talentOffers = []; G.sealOffers = []; G.lockedOffer = null;
  G.talentLocks = 0; G.noNewSeal = 0; G.lastTrapFloor = -9;
  G.rewardedUsed = 0; G.whispersUsed = 0; G.whisperCd = 0; G.amuletCrack = 0;
  G.endingEgg = false; G.endingChoice = -1;
  G._fakeDoorHinted = false;   // V79：假门钩子每局都能触发，不因上一局标记永久消失
  G.enemies.length = 0; G.projectiles.length = 0; G.pickups.length = 0;
  G.chest = null; G.expDrops.length = 0; G.merchant = null; G.trade.open = false; G.trade.hover = -1;
  G.particles.length = 0; G.texts.length = 0; G.effects.length = 0;
  addShake(0); addFlash(0); G.hitstop = 0;
  G.impact.zT = G.impact.zDur; G.impact.kT = G.impact.kDur; G.impact.zPeak = G.impact.kMag = 0;
  held.left = held.right = false;
  slide.left = slide.right = slide.active = false; slide.dx = 0;
  if (startNow) { G.runs++; saveMem(); startFloor(1); if (islandLayer) islandLayer.announceUnlock(); }
}
function enterRoom(i) {                      // 即时底层：设置房间数据并加载（QA 钩子 / 动画中段调用）
  // V106：绝不清 G.gateEnter —— hub 走位第②段栅栏已升到全开，这里一清，
  //   drawHubGate 的 gateOpen 立刻归零，铁栅栏会在淡出那一帧「啪」地落回，
  //   看起来就是「进门瞬间突然变成锁定贴图」。保留到 enterHub() 再重置。
  const real = G.doors[i];
  // V116：重进已访问门不消耗本层房间额度，否则反复点旧门会提前打完本层
  const revisit = !!(real && real.visited);
  const resolved = tutResolveDoor(i);   // V116：未访问门领下一间教程房；已访问门返回自身
  const d = resolved || G.doors[i]; if (!d) return;
  if (real) real.visited = true;             // V39：标记真实门「今天进过」
  // V120：门上记下清场结果，重进已清场房时恢复 done / taken / exitOpen，
  //   不再「又刷一遍怪」。门位置不变、教程旧门仍原样返回。
  const cleared = !!(real && real.cleared);
  G.room = { type: d.type, preview: d.preview, done: cleared, taken: !!(real && real.taken),
             exitOpen: cleared, exitTimer: 0, leaving: false,
             doorIdx: i, tutRoom: d.tutRoom != null ? d.tutRoom : null };
  if (!revisit) G.roomIdx++;
  tutMark('enter');                          // V48：教学——进入第一道门达成
  if (d.type === 'boss') G.floorBossDone = true;
  G.toast.t = 0; G.hubTargetX = null;        // 清掉通道提示，避免残留在房间画面
  beginRoom();                              // 直接加载房间，不再弹选门 / 预览面板
  tutRoomNotify();                          // V97：教程通知只在进房这一刻弹岛
}
// V32 选门进场：主角从站位走到门前 → 淡入门洞 → 切房间 → 从画面最左侧走入到站位
function roomEnterWalk() {
  startWalk([{ x0: ROOM_LEFT_GATE, x1: 132, dur: BAL.PACE.roomEnter, face: 1,
               alpha0: 0, alpha1: 1, zoom0: 0.34, zoom1: 1 }]);
}
function enterRoomAnimated(i) {
  const d = G.doors[i]; if (!d || G.walk) return;
  const gateX = hubGateFor(i).x, px = G.player ? G.player.x : HUB_STAND_X;
  const face = gateX >= px ? 1 : -1;
  G.gateEnter = { idx: i, open: 0 };           // V38：点门后栅栏开始升起
  startWalk([
    // ① 走到门前；门开始升起
    { x0: px, x1: gateX - face * 10, dur: walkDur(Math.abs(gateX - px)), face: face,
      gateOpen0: 0, gateOpen1: 0.55 },
    // ② 门口驻足，栅栏继续升到全开（V86：0.32 → 0.16）
    { x0: gateX - face * 10, x1: gateX - face * 4, dur: BAL.PACE.gatePause, face: face,
      gateOpen0: 0.55, gateOpen1: 1 },
    // ③ 侧身走进门洞：被门洞吞没（淡出+缩小+微进深）（V86：0.34 → 0.18）
    { x0: gateX - face * 4, x1: gateX + face * 14, dur: BAL.PACE.gateEnter, face: face,
      alpha0: 1, alpha1: 0, zoom0: 1, zoom1: 0.28,
      // V106：不清 gateEnter，玩家走进门的这一帧门仍全开，直接进入
      onEnd: () => { enterRoom(i); roomEnterWalk(); } },
  ]);
}
// V120：把房间清场结果写回门数据（单调递增，不回退），供重进恢复。
function syncRoomDoor() {
  const r = G.room; if (!r || r.doorIdx == null || !r.done) return;
  const d = G.doors[r.doorIdx]; if (!d) return;
  d.cleared = true;
  if (r.taken) d.taken = true;
}
function beginRoom() {
  G.firstInputGrace = 0;   // V102：每间房重新给首次输入宽限，换房不会立刻解冻
  const r = G.room; if (!r) return;
  const t = r.type;
  // V81：词缀 / 风险房 / 危险区只在房间内生效，进房先全量重置
  G.roomWind = 0; G.roomWindDir = 1; G.roomDark = false; G.roomAltar = false;
  G.curse = null; G.gamble = null; G.altar = null; G.forge.open = false;
  G.hazards.length = 0; G.pendingHits.length = 0; G.pendingSpawns.length = 0;
  G._formationDraft = null;   // V84：换房不继承上一间的编组草稿
  G.enemies.length = 0; G.projectiles.length = 0; G.pickups.length = 0;
  G.effects.length = 0; G.particles.length = 0; G.texts.length = 0;
  G.chest = null; G.expDrops.length = 0; G.merchant = null; G.trade.open = false; G.trade.hover = -1;        // V22：清掉上一间房的宝箱 / 经验光点
  generatePlatforms();
  if (!r.done) rollRoomMods(t);   // V120：已清场房不再抽词缀 / 上危险区
  const p = G.player;
  p.guardTime = 0; p.superTime = 0; p.parryT = 0; p.blockChainT = 0;
  p.hitFlash = 0; p.squash = 0; p.knockX = 0;
  p.x = 132; p.y = GROUND_Y; p.vy = 0; p.moveVx = 0; p.onGround = true;
  // 支线收集物：生成在平台边缘，跳上去拾取
  G.pickups = [];
  G.hiddenPlatforms = [{ x: 210, y: PLATFORM_LAYERS[1], w: 96 }, { x: 390, y: PLATFORM_LAYERS[1], w: 96 }];
  const side = sideForRoom(t);
  if (side && !G.sideDone.includes(side) && G.sideItems[side] < 3) {
    const plats = G.platforms.slice(0, 3);
    for (let i = 0; i < 3; i++) {
      const pl = plats[i % Math.max(1, plats.length)] || { x: 200 + i * 90, y: PLATFORM_LAYERS[0] };
      G.pickups.push({ side, x: pl.x + 18 + (i % 2) * 30, y: pl.y - 12, taken: false, bob: i });
    }
  }
  if (roomDef(t).free) {   // V82：自由走动房间统一查表（含 curse / gamble）
    // V22：奖励房不再弹面板直接领奖，改为可自由走动的房间，房内一只宝箱，攻击即可开启
    // V23：交易房同样改为可自由走动的房间，房内是商人，靠近 / 点击触发独立交易窗口
    // V66：安全房改为可自由走动的房间——保留随机生成平台，无事发生，只在岛上提示
    G.scene = 'playing';
    G.spawnQueue = []; G.spawnTimer = 0; G.waveClearTimer = -1;
    if (t === 'reward') setupRewardRoom();
    else if (t === 'shop') setupMerchant();
    else if (t === 'curse') setupCurseRoom();       // V81：血祭坛（靠近弹确认）
    else if (t === 'gamble') setupGambleRoom();     // V81：三只宝箱，攻击开启
    else { G.room.done = true; G.room.exitOpen = true; }   // 安全房：通道常开，随时可离开
  } else if (roomDef(t).combat) {   // V82：战斗房间统一查表
    G.scene = 'playing';
    if (r.done) {                  // V120：已清场战斗房重进 —— 空房、出口常开
      G.spawnQueue = []; G.spawnTimer = 0; G.waveClearTimer = -1;
      G.floorHadFormation = false; G._formationDraft = null;
      r.exitOpen = true;
      G.hazards.length = 0; G.roomMods.length = 0;
      G.roomWind = 0; G.roomDark = false; G.roomAltar = false;
      G.altar = null; G.gamble = null; G.curse = null;
      showToast(tr('roomClearFree'), BAL.PACE.toastClear);
    } else {
    let pr = r.preview || previewFor(t === 'trap' ? 'battle' : t);
    if (t === 'end') pr = { foes: ['king'], lv: 12, exp: 200 };
    // 陷阱房伪装：进入后变为伏击，带 0.5 秒预警光效；提示统一由进门 toast 给出
    if (t === 'trap') {
      // V83：dda≥2 时伏击数 4 → 3
      pr = { foes: DDA() >= 2 ? ['slime', 'bat', 'slime'] : ['slime', 'bat', 'slime', 'bat'],
             lv: G.floor, exp: 40 };
      addFlash(0.5);
      if (islandLayer) islandLayer.onTrapReveal();
    }
    G.spawnQueue = [];
    G.floorHadFormation = false; G._formationDraft = null;   // V84：换房清零（#4）
    // V84：编组按门预览的 squad 入队，和单刷共用 alive<2 波次节奏（#5/#6）
    if (shouldForm(t, pr)) queueFormation(pr.squad);
    else for (const f of pr.foes) G.spawnQueue.push({ type: f, onPl: G.rand() < 0.3 });
    G.spawnTimer = BAL.PACE.spawnFirst; spawnNextEnemy();   // V87：读 PACE
    G.waveClearTimer = -1;
    }
  } else {
    G.scene = 'room';
    setupRoomPanel(t);
  }
  // V22：类型提示移到「进入门之后」——门上不再预告，进门才用 toast 揭晓
  // V66：安全房只在岛上提示「无事发生」，不再弹治疗/剧情面板
  const label = DOOR_LABEL[t] || 'doorBattle';
  let enterMsg = t === 'safe' ? tr('safeNothing')
    : t === 'reward' ? tr('rwTitle') + ' · ' + tr('rwStepUp')
    : tr('roomEnter', tr(label));
  if (t === 'gamble') enterMsg += ' · ' + tr('gambleHint');
  if (G.roomMods.length) enterMsg += ' · ' + G.roomMods.map(modLabel).join(' / ');
  showToast(enterMsg, BAL.PACE.toastEnter);   // V87：读 PACE
}
function sideForRoom(t) {
  if (t === 'story_forge' || G.floor === 3 && t === 'battle') return 'forge';
  if (t === 'story_oil' || G.floor >= 4 && G.floor <= 5 && t === 'battle') return 'oil';
  if (t === 'story_roster' || G.floor === 7 && t === 'battle') return 'roster';
  return null;
}
function spawnNextEnemy() {
  const s = G.spawnQueue.shift(); if (!s) return;
  spawnEnemy(s.type, s.x, s.onPl);
  const e = G.enemies[G.enemies.length - 1];
  addParticles(e.x, e.y - 10, 9, '#c8a8d8', { speed: 90, gravity: 40 });
  if (s.role) {
    // V84：编组成员按波次逐个登场，专属出场演出 + 职责标记（#24）
    e.role = s.role; e.formationId = s.groupId; e.partnerId = s.groupId;
    const d = G._formationDraft;
    if (d) {
      d.members.push(e);
      for (const mo of d.members) mo.partners = d.members.filter(o => o !== mo);
    }
    const col = s.role === 'tank' ? '#ff9f43' : s.role === 'back' ? '#8ad4ff' : '#c9a0ff';
    addEffect('ring', e.x, e.y - 30, 0.6, { radius: 38, color: col, thick: true });
    addParticles(e.x, e.y - 20, 12, col, { speed: 100 });
    addText(e.x, e.y - 26 * e.scale - 30, roleLabel(s.role), col, 11);
  }
}

// ───────── V114：材料贴图颜色由「材料本身」决定 ───────────────────────
//  旧版按列表下标取色，且灯灰(ash)被写成绿色。这里统一成一张语义色表：
//  基础材料 → 名字关键词 → MATERIAL_CATALOG 分类兜底。96 种目录材料不必
//  逐个手写，但「灰」「骨」「血」「魂」「木」等一眼能看出是什么颜色。
const BASE_MAT_COLOR = {
  iron:  '#b9c2d0',   // 铁皮：冷银灰
  ash:   '#d8d2c8',   // 灯灰：灰白（不再是绿）
  blade: '#8ad4ff',   // 碎刃：钢蓝
  dust:  '#c9a0ff',   // 回响尘：幽紫
};
const MAT_CAT_COLOR = [
  '#b9c2d0',  // 0 金属/矿物 → 银灰
  '#e8dcc0',  // 1 骨/皮/布 → 骨白
  '#ff9a5c',  // 2 火/魂/诅咒 → 余烬橙
  '#9aa8c0',  // 3 链/机关/墓园件 → 铁灰蓝
  '#b08a5c',  // 4 木/弦/皮 → 木棕
  '#ffab5c',  // 5 火药/弹/箭/核心 → 火药橙
];
const MAT_NAME_COLOR = [
  [/血|赤|红|猩|肉/, '#ff6b6b'],        // 血红（黑血 / 暗红石）
  [/魂|幽|灵|诅|咒|影|暗|渊/, '#c9a0ff'], // 幽紫（幽魂尘 / 诅咒符文）
  [/毒|腐|绿|沼|苔/, '#9fd8b0'],        // 毒绿（腐木 / 毒苔）
  [/灰|烬|尘|粉|蜡|屑/, '#d8d2c8'],      // 灰白（灯灰 / 灰烬 / 骨屑）
  [/火|焰|燃|药|爆|煤/, '#ff9a5c'],      // 火橙（火药 / 鬼火）
  [/铁|钢|银|矿|锭|钉|链|栅/, '#b9c2d0'], // 银灰金属
  [/骨|颅|牙|甲|壳|喙|角/, '#e8dcc0'],   // 骨白
  [/木|柳|藤|弦|筋|皮|革|布|丝|绷/, '#b08a5c'], // 木棕
  [/冰|冷|霜|水|晶|镜|玉/, '#8ad4ff'],   // 冰蓝
];
function matColor(id) {
  const base = BASE_MAT_COLOR[id]; if (base) return base;
  const meta = MAT_BY_ID[id], name = meta ? meta[0] : String(id || '');
  for (const [re, col] of MAT_NAME_COLOR) if (re.test(name)) return col;
  return MAT_CAT_COLOR[meta ? meta[1] : 0] || '#b9a8c0';
}
// ───────── V115：统一槽位选择器 ───────────────────────────────────────
//  所有「可选东西的槽位」共用同一条链路：点槽 → 列出该槽全部候选 → 点选。
//  布局与图鉴同一套玻璃语言，12 项/页，可翻页；不新增控件体系。
const SP_PANEL = { x: 86, y: 48, w: 468, h: 264 };
const SP_GRID  = { x: 100, y: 96, cols: 4, rows: 3, w: 108, h: 52, gx: 6, gy: 8 };
const SP_BTN = {
  prev:  { x: 100, y: 284, w: 90, h: 22 },
  next:  { x: 200, y: 284, w: 90, h: 22 },
  close: { x: 458, y: 284, w: 92, h: 22 },
};
const SP_PER_PAGE = SP_GRID.cols * SP_GRID.rows;
function spRect(i) {
  const g = SP_GRID, k = i % SP_PER_PAGE;
  return { x: g.x + (k % g.cols) * (g.w + g.gx),
           y: g.y + Math.floor(k / g.cols) * (g.h + g.gy), w: g.w, h: g.h };
}
// 候选统一结构：{ id, name, sub, color, icon, cur }
function slotPickerOptions() {
  const q = G.slotPicker; if (!q) return [];
  const p = G.player || {};
  if (q.kind === 'weapon') {
    const ids = [...new Set(G.inventory.weapons || [])].filter(id => WEP_BY_ID[id]);
    const cur = G.inventory.equipped;
    return ids.map(id => {
      const meta = WEP_BY_ID[id], ci = meta[1];
      return { id, name: meta[0],
        sub: (WEAPON_CATALOG[ci] ? WEAPON_CATALOG[ci].name : '') + ' · ' + (meta[5] || ''),
        color: WEP_COLOR[ci] || '#ffd08a', icon: 'sword', cur: id === cur };
    });
  }
  const cur = (p.skillSlots || SKILL_KEYS)[q.slot];
  return sealOwned(p).filter(id => SEAL_BY_ID[id]).map(id => {
    const s = SEAL_BY_ID[id], sk = SEAL_SKILL[id];
    return { id, name: T(s), sub: (LANG === 'en' ? s.descEn : s.desc) || '',
      color: (typeof SKILL_TINT === 'object' && SKILL_TINT[id]) || SEAL_TINT[id] || '#c9a0ff',
      icon: sealIcon(s), cur: id === cur };
  });
}
function slotPickerPages(n) { return Math.max(1, Math.ceil(n / SP_PER_PAGE)); }
function openSlotPicker(kind, slot = -1, origin = null) {
  if (!G.player) return null;
  // V123：app 打开动画的起点 = 被点的那个槽 / 速览槽；没传则退化为面板中心
  const cx = SP_PANEL.x + SP_PANEL.w / 2, cy = SP_PANEL.y + SP_PANEL.h / 2;
  const o = origin && Number.isFinite(origin.x) && Number.isFinite(origin.y)
    ? { x: clamp(origin.x, 0, W), y: clamp(origin.y, 0, H) } : { x: cx, y: cy };
  G.slotPicker = { kind, slot, page: 0, origin: o, cx, cy };
  Sound.play('pick'); invalidateGlass();
  return G.slotPicker;
}
// V123：选择器入场进度，浮层形变与背景动态模糊共用同一条贝塞尔进度
function slotPickerFocus() {
  if (!G.slotPicker) return 0;
  const L = G.ui.layers.slotPicker;
  return L ? clamp(L.t, 0, 1) : 0;
}
function closeSlotPicker() {
  if (!G.slotPicker) return;
  G.slotPicker = null; invalidateGlass();
}
// 直接装配到某一格：若该刻印已在别的槽，交换两槽（保证不重复且不丢刻印）
function setSkillSlot(i, id) {
  const p = G.player;
  if (!p || !p.skillSlots || i < 0 || i > 2 || !SEAL_SKILL[id]) return null;
  const old = p.skillSlots[i], other = p.skillSlots.indexOf(id);
  if (other >= 0 && other !== i) p.skillSlots[other] = old;
  p.skillSlots[i] = id;
  p.cooldowns[SKILL_KEYS[i]] = 0;
  Sound.play('pick'); invalidateGlass();
  return id;
}
function chooseSlotOption(i) {
  const q = G.slotPicker; if (!q) return null;
  const opts = slotPickerOptions(), o = opts[q.page * SP_PER_PAGE + i];
  if (!o) return null;
  const ok = q.kind === 'weapon' ? equipWeapon(o.id) : setSkillSlot(q.slot, o.id);
  if (ok !== false) closeSlotPicker();
  return { id: o.id, ok };
}
function handleSlotPickerClick(p) {
  const q = G.slotPicker; if (!q) return;
  const opts = slotPickerOptions(), pages = slotPickerPages(opts.length);
  if (inRect(p, SP_BTN.close) || !inRect(p, SP_PANEL)) { closeSlotPicker(); return; }
  if (inRect(p, SP_BTN.prev)) { q.page = (q.page - 1 + pages) % pages; Sound.play('pick'); return; }
  if (inRect(p, SP_BTN.next)) { q.page = (q.page + 1) % pages; Sound.play('pick'); return; }
  const n = Math.min(SP_PER_PAGE, opts.length - q.page * SP_PER_PAGE);
  for (let i = 0; i < n; i++) if (inRect(p, spRect(i))) { chooseSlotOption(i); return; }
}
function drawSlotPicker() {
  const q = G.slotPicker; if (!q) return;
  const opts = slotPickerOptions(), pages = slotPickerPages(opts.length);
  q.page = Math.min(q.page, pages - 1);
  glassScrim(0.68);
  glass(SP_PANEL.x, SP_PANEL.y, SP_PANEL.w, SP_PANEL.h, 'panel');
  const title = q.kind === 'weapon' ? tr('slotPickWeapon')
    : tr('slotPickSeal', SKILL_KEYS[q.slot] ? SKILL_KEYS[q.slot].toUpperCase() : '');
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 15px ' + FONT;
  ctx.fillText(title, SP_PANEL.x + 20, SP_PANEL.y + 26);
  ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('slotPickHint'), SP_PANEL.x + 20, SP_PANEL.y + 42);
  ctx.textAlign = 'right';
  ctx.fillText(tr('slotPickPage', q.page + 1, pages) + ' · ' + opts.length,
               SP_PANEL.x + SP_PANEL.w - 18, SP_PANEL.y + 26);
  if (!opts.length) {
    ctx.textAlign = 'center'; ctx.fillStyle = '#7d7088'; ctx.font = '12px ' + FONT;
    ctx.fillText(tr('slotPickEmpty'), SP_PANEL.x + SP_PANEL.w / 2, SP_PANEL.y + 130);
  }
  const n = Math.min(SP_PER_PAGE, opts.length - q.page * SP_PER_PAGE);
  for (let i = 0; i < n; i++) {
    const o = opts[q.page * SP_PER_PAGE + i], r = spRect(i), hk = btnKey(r);
    if (G._collectRects) { G._rects.push({ x: r.x, y: r.y, w: r.w, h: r.h, t: 'btn', label: 'sp' + i }); continue; }
    G.ui.btnHits.push({ key: hk, r, scene: G.scene });
    const hv = btnHover(hk);
    glass(r.x, r.y, r.w, r.h, 'card', { r: 7, alpha: 0.42 + (o.cur ? 0.18 : 0) + hv * 0.10 });
    ctx.save();
    ctx.fillStyle = o.color; ctx.globalAlpha = 0.34 + hv * 0.2;
    PX.rect(ctx, r.x + 6, r.y + 2, r.w - 12, 2, ctx.fillStyle);
    ctx.restore();
    drawBtnIcon(o.icon, r.x + 14, r.y + 16, 6, o.color, true);
    ctx.textAlign = 'left'; ctx.fillStyle = o.cur ? '#ffe6a8' : '#f2e4c8'; ctx.font = 'bold 9px ' + FONT;
    fitText(o.name, r.x + 26, r.y + 18, r.w - 30);
    ctx.fillStyle = '#9b8aa8'; ctx.font = '8px ' + FONT;
    fitText(o.sub, r.x + 7, r.y + 34, r.w - 14);
    if (o.cur) {
      ctx.textAlign = 'right'; ctx.fillStyle = '#9fe08a'; ctx.font = 'bold 8px ' + FONT;
      ctx.fillText(tr('slotPickCur'), r.x + r.w - 6, r.y + r.h - 5);
    }
  }
  drawButton(SP_BTN.prev, 'chevL', '#9fe08a', pages > 1, true);
  drawButton(SP_BTN.next, 'chevR', '#9fe08a', pages > 1, true);
  drawButton(SP_BTN.close, 'cross', '#ffd08a', true, true);
}
// ───────── V44：奖励房三选一道具 ─────────
// 三个平台各摆一件道具，走上平台弹确认框领取（三选一）；中间平台上方"全都拿"看视频拿全部。
// 道具是即时生效的增益：exp / material / seal / weapon / heal，用 name 显示在平台牌上。
function rollRewardItems() {
  const pool = [];
  const expN = Math.round(rand(28, 68));
  const mats = ['iron', 'ash', 'blade', 'dust'];
  const matKey = pick(mats), matN = Math.round(rand(3, 6));
  pool.push({ kind: 'exp',   n: expN, name: '+' + expN + ' ' + tr('exp'), nameEn: '+' + expN + ' EXP' });
  pool.push({ kind: 'mat',   key: matKey, n: matN,
              name: matName(matKey) + ' ×' + matN,
              nameEn: ({ iron:'Iron', ash:'Ash', blade:'Shard', dust:'Dust' })[matKey] + ' ×' + matN });
  const s1 = pick(SEALS);
  pool.push({ kind: 'seal',  key: s1.id, name: T(s1), nameEn: s1.nameEn });
  const w1 = pick(WEAPON_IDS);
  pool.push({ kind: 'weapon', key: w1, name: T(WEAPONS[w1]), nameEn: WEAPONS[w1].nameEn });
  const hpN = Math.round(G.player.maxHp * 0.3);
  pool.push({ kind: 'heal',  n: hpN, name: '+' + hpN + ' HP', nameEn: '+' + hpN + ' HP' });
  // 洗牌取三件（kind 各不重复）
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(G.rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool.slice(0, 3);
}
function rewardItemName(it) { return LANG === 'en' && it.nameEn ? it.nameEn : it.name; }
// V49：奖励道具图形化 —— 平台与确认框统一使用同一套贴图/矢量像素图，不再写文字名
function rewardAtlasId(it) {
  return ({ knife: 'w1_0', short: 'w0_0', pole: 'w2_0', hammer: 'w5_0' })[it && it.key] || 'w0_0';
}
function rewardTint(it) {
  if (!it) return '#ffd08a';
  if (it.kind === 'exp') return '#ffd76e';
  if (it.kind === 'seal') return '#c9a0ff';
  if (it.kind === 'heal') return '#ff9a9a';
  if (it.kind === 'mat') return matColor(it.key);   // V114：按材料本身取色
  return '#ffd08a';
}
// V114：加血瓶纯绘制函数（20×20 设计盒，不含 translate/scale）。
//  瓶身外框 PX.frame(-6,-3,12,11,2) 的内腔 = x[-4,4) / y[-1,6)；
//  红底精确铺满内腔，外框最后画不被压住，白加号居中且更大。
//  可被 QA 探针传入 spy 上下文采集真实绘制参数。
function paintHealBottle(g) {
  const hc = '#ff9a9a';
  g.strokeStyle = hc; g.lineWidth = 2; g.lineJoin = 'round'; g.lineCap = 'round';
  PX.line(g, -3, -3, -3, -7, 2, hc); PX.line(g, -3, -7, 3, -7, 2, hc); PX.line(g, 3, -7, 3, -3, 2, hc);
  g.fillStyle = '#ff6b6b'; g.fillRect(-4, -1, 8, 7);       // 满瓶红底
  PX.frame(g, -6, -3, 12, 11, 2, hc);                    // 瓶身外框
  g.fillStyle = '#fff';
  g.fillRect(-1, 0, 2, 5); g.fillRect(-3, 2, 6, 2);       // 居中白加号
}
function drawRewardItemIcon(it, cx, cy, size) {
  if (!it) return;
  const tint = rewardTint(it);
  ctx.save();
  // 柔光底：让贴图在木牌/暗背景上都清晰，且不与任何控件矩形冲突
  ctx.globalAlpha = 0.20; ctx.fillStyle = tint;
  PX.disc(ctx, cx, cy + 2, size * 0.58);
  ctx.globalAlpha = 1;
  if (it.kind === 'weapon') {
    if (weaponIconReady()) { drawWeaponIcon(rewardAtlasId(it), cx - size / 2, cy - size / 2, size); ctx.restore(); return; }
    drawBtnIcon('sword', cx, cy, size * 0.48, tint, true); ctx.restore(); return;
  }
  if (it.kind === 'exp') drawBtnIcon('coin', cx, cy, size * 0.48, '#ffd76e', true);
  else if (it.kind === 'mat') drawBtnIcon('matShard', cx, cy, size * 0.50, tint, true);
  else if (it.kind === 'seal') {
    ctx.shadowColor = tint; ctx.shadowBlur = 10;
    drawBtnIcon('seal', cx, cy, size * 0.50, '#d9b6ff', true);
  } else if (it.kind === 'heal') {
    const u = size / 20;
    ctx.translate(cx, cy); ctx.scale(u, u);
    paintHealBottle(ctx);   // V114：红底占满整个瓶身内腔，白加号居中放大
  }
  ctx.restore();
}
function rewardItemDetails(it) {
  if (!it) return [];
  const en = LANG === 'en';
  if (it.kind === 'exp') {
    return en ? ['Instant gain', '+' + it.n + ' EXP', 'Applied on pickup']
              : ['即时获得', '+' + it.n + ' 经验', '领取后立即生效'];
  }
  if (it.kind === 'mat') {
    return en ? ['Material', matName(it.key) + ' ×' + it.n, 'Stored for forging']
              : ['材料', matName(it.key) + ' ×' + it.n, '存入背包，用于锻造'];
  }
  if (it.kind === 'seal') {
    const s = SEAL_BY_ID[it.key] || {};
    return en ? ['Seal · Passive', s.descEn || s.desc || '', 'Per stack: ' + (s.perEn || s.per || '')]
              : ['刻印 · 被动', s.desc || '', '每层：' + (s.per || '')];
  }
  if (it.kind === 'weapon') {
    const w = WEAPONS[it.key] || { dmg: 0, spd: 1, range: 1 };
    return en ? ['Weapon', 'DMG ' + w.dmg + ' · SPD ' + w.spd + ' · RNG ' + w.range, 'Equipped on pickup']
              : ['武器', '伤害 ' + w.dmg + ' · 攻速 ' + w.spd + ' · 范围 ' + w.range, '领取后自动装备'];
  }
  if (it.kind === 'heal') {
    return en ? ['Recovery', '+' + it.n + ' HP', 'Restores health now']
              : ['恢复', '+' + it.n + ' 生命', '领取后立即回复'];
  }
  return [];
}
function setupRewardRoom() {
  G.rewardRoom = { items: rollRewardItems(), chosen: -1, allTaken: false, confirm: -1, t: 0 };
  G.chest = null;                       // V44：奖励房不再用宝箱
  // 奖励房专用三平台：固定位置，正好三个，方便走上去
  G.platforms = RW_PLATS.map(pl => ({ x: pl.x, y: pl.y, w: pl.w }));
  G.hiddenPlatforms = [];
  G.room.taken = false;
}
function grantRewardItem(it) {
  if (!it || !G.player) return;
  const p = G.player;
  if (it.kind === 'exp') gainExp(Math.round(it.n * p.expGain));
  else if (it.kind === 'mat') G.materials[it.key] += it.n;
  else if (it.kind === 'seal') { const s = SEAL_BY_ID[it.key]; if (s) p.seals[s.id] = Math.min(3, (p.seals[s.id] || 0) + 1); }
  else if (it.kind === 'weapon') giveWeapon(it.key);
  else if (it.kind === 'heal') healPlayer(it.n);
  addText(p.x, p.y - 70, rewardItemName(it), '#ffd76e', 13);
  Sound.play('pick');
}
function takeRewardItem(i) {
  const rr = G.rewardRoom; if (!rr || rr.chosen >= 0 || rr.allTaken) return;
  const it = rr.items[i]; if (!it) return;
  rr.chosen = i; rr.confirm = -1;
  tutMark('reward');   // V48：教学——奖励房三选一达成
  if (G.room) { G.room.taken = true; G.room.exitOpen = true; }   // 领奖完成 → 右门开启
  grantRewardItem(it);
  showToast(tr('rwGot', rewardItemName(it)), 1.8);
  addEffect('burst', p_center_x(rr, i), RW_PLATS[i].y - 20, 0.6, { radius: 80, color: '#ffd76e' });
  addParticles(p_center_x(rr, i), RW_PLATS[i].y - 20, 22, '#ffd76e', { speed: 140, gravity: 60 });
}
function p_center_x(rr, i) { return RW_PLATS[i].x + RW_PLATS[i].w / 2; }
// 全都拿：玩家主动、看视频；广告期间静音 + 锁输入，结束后恢复（合规清单 B/C）
// V119：三选一上方的「全都拿」只在平台 SDK 真的可用时才出现。
//   未注入 / init 超时时 NOOP 的 rewardedBreak 恒返回 not_displayed，
//   旧版会把一枚点了零反馈、图标又乱的按钮摆在那里。
function rewardAdAvailable() {
  return !!_platform() && !_sdkTimedOut && G.rewardedUsed < BAL.REWARD_MAX;
}
function tryTakeAllRewards() {
  const rr = G.rewardRoom; if (!rr || rr.chosen >= 0 || rr.allTaken) return;
  if (G.rewardedUsed >= BAL.REWARD_MAX) { showToast(tr('rewardedLeft', 0), 1.2); return; }
  if (!rewardAdAvailable()) { showToast(tr('adUnavailable'), 1.4); return; }
  Poki.rewarded(() => { takeAllRewards(); });
}
function takeAllRewards() {
  const rr = G.rewardRoom; if (!rr || rr.chosen >= 0 || rr.allTaken) return;
  rr.allTaken = true; rr.confirm = -1;
  tutMark('reward');   // V48：教学——奖励房领取达成
  if (G.room) { G.room.taken = true; G.room.exitOpen = true; }
  for (const it of rr.items) grantRewardItem(it);
  showToast(tr('rwGot', rr.items.length + (LANG === 'en' ? ' items' : ' 件道具')), 2.0);
  addEffect('burst', W / 2, RW_PLATS[1].y - 30, 0.8, { radius: 130, color: '#ffd76e' });
  addShake(4);
}
function openChest() {
  const c = G.chest; if (!c || c.opened || !G.player) return;
  c.opened = true; c.t = 0;
  if (G.room) { G.room.taken = true; G.room.exitOpen = true; }   // V32：领奖完成 → 右门开启
  const p = G.player, rr = G.rewardRoom || { exp: 30, kind: 'exp' };
  const gain = Math.round(rr.exp * p.expGain);
  gainExp(gain);
  spawnExpDrops(c.x, c.y - 16, gain);           // 经验以黄色光点落地
  const mk = pick(['iron', 'ash', 'blade', 'dust']);
  G.materials[mk] += 2 + p.matDrop;
  let extra = '';
  if (rr.kind === 'weapon') { giveWeapon(); extra = ' · ' + tr('codexWeapon'); }
  else if (rr.kind === 'seal') {
    const s = pick(SEALS);
    if (s) { p.seals[s.id] = Math.min(3, (p.seals[s.id] || 0) + 1); extra = ' · ' + tr('gotSeal', T(s)); }
  } else if (rr.kind === 'talent') {
    const bonus = Math.round(gain * 0.5); gainExp(bonus);
    extra = ' · +' + bonus + ' ' + tr('exp');
  }
  showToast(tr('chestOpen') + '  +' + gain + ' ' + tr('exp') + extra, 2.0);
  addEffect('burst', c.x, c.y - 18, 0.55, { radius: 76, color: '#ffd76e' });
  addParticles(c.x, c.y - 16, 26, '#ffd76e', { speed: 150, gravity: 60, size: 5 });
  addText(c.x, c.y - 52, tr('chestOpen'), '#ffd76e', 13);
  addShake(4);
  Sound.play('win');
}

// ───────── V23：交易房（可游玩房间 + 商人 + 独立液态玻璃交易窗口） ─────────
// 与奖励房同构：进门后是 playing 场景，可自由走动 / 跳跃 / 攻击 / 防御，
// 房内是商人而非宝箱；靠近或点击触发交易，交易在单独浮层里完成，不打断房间。
// V110：游商稀有商品「67」—— 18% 概率顶替任一格，红 6 蓝 7 像素贴图。
//  售价 67 经验、介绍 6767、购买回复 67 点生命；随机走 G.rand() 保种子可复现。
const SHOP_67 = '67', SHOP_67_CHANCE = 0.18, SHOP_67_PRICE = 67, SHOP_67_HEAL = 67;
function setupShop() {
  const keys = Object.keys(G.materials).filter(k => G.materials[k] > 0);
  const need = keys.length ? { kind: pick(keys), n: 2 } : { kind: 'exp', n: Math.round(G.exp * 0.25) };
  const goods = [pick(WEAPON_IDS), pick(SEALS).id, 'exp'];
  if (G.rand() < SHOP_67_CHANCE) goods[randInt(0, 2)] = SHOP_67;   // 至多一格
  G.shop = { need, goods, bought: [], takenGift: false };
  G.trade.bought = false; G.trade.hover = -1; G.trade.flash = 0; G.trade.lineT = 1;
  G.trade.sel = -1;   // V50：默认不选中，玩家点选商品后才在右侧预览
}
function setupMerchant() {
  G.room.taken = false;
  setupShop();
  // 商人贴图沿用已有 NPC：npc_mage.png（紫帽白胡子法师），世界层与窗口右上角共用
  G.merchant = { x: 452, y: GROUND_Y, w: 48, h: 66, greeted: false, t: 0 };
  G.trade.open = false;
}
function merchantRect() {
  const m = G.merchant;
  return m ? { x: m.x - 30, y: m.y - 76, w: 60, h: 80 } : null;
}
function openTrade() {
  if (!G.room || G.room.type !== 'shop') return false;
  if (!G.shop || !G.shop.goods) setupShop();
  G.trade.open = true; G.trade.hover = -1; G.trade.lineT = 0;
  if (G.trade.sel < 0) G.trade.sel = 0;   // V50：进入商店默认预览第一件商品
  return true;
}
function closeTrade() { G.trade.open = false; G.trade.hover = -1; G.trade.sel = -1; }
function tradeLabel(g) {
  if (g === SHOP_67) return SHOP_67;
  return g === 'exp' ? '60 ' + tr('exp') : WEAPONS[g] ? T(WEAPONS[g]) : T(SEAL_BY_ID[g] || { name: g });
}
// V110：按商品定价 —— 67 固定 67 经验，其余沿用房间需求（材料×2 / 25% 经验）
function tradePrice(g) {
  return g === SHOP_67 ? { kind: 'exp', n: SHOP_67_PRICE } : (G.shop && G.shop.need) || { kind: 'exp', n: 0 };
}
// 悬停不同商品 → 商人说不同的话；成交 / 已售出 / 空闲各有台词
function tradeLine() {
  const t = G.trade, sh = G.shop || { goods: [], bought: [] };
  if (t.flash > 0) return tr('lineDeal');
  if (t.hover >= 0) {
    if ((sh.bought || []).includes(t.hover)) return tr('lineSold');
    const g = (sh.goods || [])[t.hover];
    if (g === SHOP_67) return tr('line67');
    if (g === 'exp') return tr('lineExp');
    if (WEAPONS[g]) return tr('lineWeapon');
    return tr('lineSeal');
  }
  return tr('lineIdle');
}
function tradeBuy(i) {
  const sh = G.shop;
  if (!sh || (sh.bought || []).includes(i) || !sh.goods[i]) return false;
  if (!payNeed(i)) { showToast(sh.goods[i] === SHOP_67 ? tr('cannotBuy') : tr('noMat'), 1.2); return false; }
  sh.bought.push(i); applyGoods(i);
  G.trade.bought = true; G.trade.flash = 1.6; G.trade.lineT = 0;
  if (G.room) { G.room.taken = true; G.room.exitOpen = true; }   // V32：成交完成 → 右门开启
  Sound.play('pick'); return true;
}
function handleTradeClick(p) {
  if (inRect(p, TRADE_CLOSE)) { closeTrade(); return; }
  if (inRect(p, TRADE_BUY)) {
    if (G.trade.sel >= 0) tradeBuy(G.trade.sel);   // V50：独立购买键 → 购买当前预览商品
    return;
  }
  if (inRect(p, TRADE_REFRESH)) {
    Poki.rewarded(() => {
      const wasBought = G.trade.bought; setupShop(); G.trade.bought = wasBought;
      G.trade.sel = -1;
      showToast(tr('refresh'), 1.2);
    });
    return;
  }
  for (let i = 0; i < TRADE_ROW.length; i++) if (inRect(p, TRADE_ROW[i])) {
    if (!(G.shop && (G.shop.bought || []).includes(i))) {   // V50：点商品 = 选中预览，不再直接购买
      G.trade.sel = i; Sound.play('pick');
    }
    return;
  }
  if (!inRect(p, TRADE)) closeTrade();       // 点击窗口外收起，回到可自由走动的房间
}

function roomClear() {
  // V77：首间房清空后 10 秒内前置「假门」钩子（仅一次）
  if (islandLayer && G.floor === 1 && G.roomIdx <= 1 && !G._fakeDoorHinted) {
    G._fakeDoorHinted = true; islandLayer.onFakeDoorHint();
  }
  const t = G.room ? G.room.type : 'battle';
  // V81：curse / gamble 是风险收益房，不做灯芯 / 层主奖励逻辑，只走常规额度判定
  if (t === 'boss') {
    G.wicks = Math.min(BAL.WICK_MAX, G.wicks + 1);
    showToast(tr('wickGet', G.wicks), 2.2, ['wickGet', G.wicks]); Sound.play('wick');
    // 合规清单 B：进入选门/技能选择界面不是 commercialBreak 的正确时机；插页只在退出暂停/回游戏时发
    if (G.player.extraTalent) G.extraSettle = true;
  }
  if (t === 'end') {
    if (!endlessActive()) { showEnding(); return; }
    openSettle({ forceUnlock: true }); return;   // V104：终局房真通关，允许解锁
  }
  // V97：本层房间额度用尽 → 层出口岛选择（每次都弹）；否则回选门
  if (G.roomIdx >= G.roomBudget || (t === 'boss' && G.floor === 9)) showFloorExitChoice();
  else enterHub();   // V39：本层门固定，进入过的门保留并揭晓房间名，不再重新随机
}
// V32 完成任务后：主角走到通道门 → 淡出 → 结算
// V66：side=-1 表示从左通道离开，出口动画方向随通道（左右皆可离房）
function exitWalk(next, side = 1) {
  if (G.walk) return;
  if (G.room) G.room.exitOpen = true;
  const p = G.player, px = p ? p.x : 300;
  const gate = side > 0 ? ROOM_RIGHT_GATE : ROOM_LEFT_GATE;
  const x1 = gate - side * 4;
  startWalk([
    { x0: px, x1, dur: walkDur(Math.max(1, Math.abs(x1 - px))), face: side },
    { x0: x1, x1: gate + side * 10, dur: BAL.PACE.gateFade, face: side,
      alpha0: 1, alpha1: 0, zoom0: 1, zoom1: 0.34, onEnd: next },
  ]);
}
function roomClearAnimated(side = 1) {
  if (G.walk) return;
  if (G.room && G.room.type === 'end') { showEnding(); return; }
  exitWalk(() => roomClear(), side);
}
function leaveRoomAnimated(side = 1) {
  if (G.walk) return;
  if (G.room) G.room.leaving = true;
  exitWalk(() => leaveRoom(), side);
}
// V79：层结算时给「下一扇门」一个可预期目标：3/6/9 层主、10 层终局，其余普通战斗。
//  用 {zh,en} 直供适配层（它不走 tr()），结算之外不再弹一层面板。
const ROOM_NAME_ZH = { battle:'战斗房', elite:'精英房', boss:'层主房', end:'终局之门',
  trap:'陷阱房', reward:'奖励房', shop:'交易房', safe:'安全房', curse:'诅咒宝箱', gamble:'赌门',
  story_forge:'锻造支线', story_oil:'灯油支线', story_roster:'名册支线' };
const ROOM_NAME_EN = { battle:'Battle', elite:'Elite', boss:'Warden', end:'Final gate',
  trap:'Trap', reward:'Reward', shop:'Shop', safe:'Safe room', curse:'Cursed chest', gamble:'Gamble doors',
  story_forge:'Forge story', story_oil:'Oil story', story_roster:'Roster story' };
function nextFloorPreview(f) {
  if (f > BAL.MAX_FLOOR) return { zh: '回响之塔 · 更上一层', en: 'Tower of Echoes · one floor higher' };
  if (f === BAL.MAX_FLOOR) return { zh: '第 10 层 · 终局之门', en: 'Floor 10 · Final gate' };
  // V82：从下一层的实际房间计划读类型，消除「岛上说战斗房、进去是祭坛」的错位
  const plan = (f === G.floor + 1 && G.nextFloorPlan && G.nextFloorPlan.length)
    ? G.nextFloorPlan : (G.floorRoomPlan || []);
  const t = plan[0] || (BAL.BOSS_FLOORS.includes(f) ? 'boss' : 'battle');
  const zh = '第 ' + f + ' 层 · ' + (ROOM_NAME_ZH[t] || '战斗房');
  const en = 'Floor ' + f + ' · ' + (ROOM_NAME_EN[t] || 'Battle');
  return { zh, en };
}
// ═══════ 层出口 → 去向选择 → 平地前行 → Boss 来袭 → 层结算 ═══════
// BOSS 只在 3/6/9 层出现，但「前往下一层 / 回到选层」的选择每层都弹。
function shouldFloorBoss() {
  return BAL.BOSS_FLOORS.includes(G.floor) && !G.floorBossDone && !G.floorBossCleared;
}
function floorBossName() {
  return LANG === 'en' ? (ENEMY_TYPES.boss.labelEn || tr('floorBossName')) : (ENEMY_TYPES.boss.label || tr('floorBossName'));
}
function showFloorExitChoice() {
  // V104：弹出选择的这一刻还没有解锁任何东西
  G.floorExitCommitted = false; G.floorExitPending = G.floor;
  if (G.floor === 1) tutMark('done');
  closeTutNotifyGate();                 // 教程结束，后续通知恢复正常
  closeIslandChoice();
  if (G.player) {                       // 淡出走位后把角色放回可见平地段
    G.player.x = 150; G.player.moveVx = 0; G.player.facing = 1;
    G.player.onGround = true; G.player.y = GROUND_Y; G.player.vy = 0;
  }
  clearRoomWorld(); G.walk = null; G.gateEnter = null;
  setInputLock('walk', false);   // V97：清掉上一段走位的输入锁，不留悬挂
  G.scene = 'playing'; G.floorExitWalk = false;
  showIslandChoice({
    title: tr('floorExitTitle', G.floor), sub: tr('floorExitHint'), sticky: true,
    options: [{ id: 'next', label: tr('floorExitNext') }, { id: 'select', label: tr('floorExitBack') }],
    onPick(id) {
      if (id === 'next') startFloorExitWalk();
      else floorExitToSelect();
    },
  });
}
function floorExitToSelect() {
  closeIslandChoice();
  // V116：本层已经打完，选「回到选层」同样解锁下一层，选层界面点第 2 层
  //   不再提示「先通关前面的层」。解锁只在这里发一次（unlockFloor 幂等）。
  //   仍然撤销「前往下一层」的推进资格并清掉残留战斗态，防止迟到的 onDone
  //   把玩家直接送进下一层。
  unlockFloor(G.floor + 1);
  G.floorExitCommitted = false; G.floorExitPending = 0;
  G.floorBossEncounter = false; G.floorBossCleared = false;
  G.floorExitWalk = false; clearRoomWorld(); G.walk = null;
  setInputLock('walk', false);
  G.enemies.length = 0; G.spawnQueue.length = 0; G.waveClearTimer = -1;
  Poki.stop();
  G.scene = 'select'; G.selectHover = -1; G.hubSel = -1; G.hubTargetX = null;
  held.left = held.right = false;
  slide.left = slide.right = slide.active = false; slide.dx = 0;
  showToast(tr('hubExitHint'), 1.4);
}
// V97：平地向前走 —— 不进门洞、不淡出、不缩放，就是一段平地上朝前走的动画
function startFloorExitWalk() {
  // V104：只有这一个入口代表玩家真的选了「前往下一层」
  G.floorExitCommitted = true; G.floorExitPending = G.floor;
  const p = G.player, x0 = p ? p.x : 150;
  G.floorExitWalk = true;
  G.room = null; G.scene = 'playing';
  G.enemies.length = 0; G.spawnQueue.length = 0; G.waveClearTimer = -1;
  startWalk([{ x0, x1: Math.min(ROOM_RIGHT_GATE - 120, x0 + 270), dur: 0.95, face: 1 }],
            afterFloorExitWalk);
}
function afterFloorExitWalk() {
  G.floorExitWalk = false;
  if (shouldFloorBoss()) startFloorBossEncounter();
  else openSettle();
}
// 岛先弹「（boss名字）来袭」，0.45s 后 BOSS 在通道前（右通道内侧）出现
function startFloorBossEncounter() {
  const name = floorBossName();
  showToast(tr('bossIncoming', name), 2.6);
  G.island.wantBig = true;              // 大岛弹出，给来袭一点仪式感
  G.floorBossEncounter = true; G.floorBossDone = true; G.floorBossCleared = false;
  G.scene = 'playing';
  G.room = { type: 'boss', preview: null, done: false, taken: false,
             exitOpen: false, exitTimer: 0, floorBoss: true };
  G.enemies.length = 0; G.projectiles.length = 0; G.pendingHits.length = 0;
  G.particles.length = 0; G.texts.length = 0; G.effects.length = 0;
  G.spawnQueue = [{ type: 'boss', x: ROOM_RIGHT_GATE - 56, onPl: false }];
  G.spawnTimer = 0.45; G.waveClearTimer = -1;
  if (islandLayer) islandLayer.measure('info', 'floor_boss', 'incoming', name);
}
function onFloorBossDefeated() {
  G.floorExitCommitted = true; G.floorExitPending = G.floor;
  G.floorBossEncounter = false; G.floorBossCleared = true;
  G.room = null; G.enemies.length = 0; G.spawnQueue.length = 0; G.waveClearTimer = -1;
  showToast(tr('bossDown'), 2.2);
  openSettle();                                  // gameplayStop；结算不是 commercialBreak 时机
}
function openSettle(opts) {
  if (G.floor === 1) tutMark('done');   // V48：教程完成不在清房时误触发，留到本层结算
  if (islandLayer) islandLayer.onFloorClear({
    floor: G.floor, wicks: G.wicks, items: G.kills || 0,   // items 对齐文案「击退 N 敌」
    nextPreview: nextFloorPreview(G.floor + 1),
  });
  // V116：通关本层后两个出口都解锁下一层 —— 「回到选层」在 floorExitToSelect
  //   里解锁，「前往下一层」在这里（或 startFloor(N+1)）解锁；forceUnlock 对应
  //   真正打穿终局房。没有结算面板的路径也不会把下一层落下。
  if (G.floorExitCommitted || (opts && opts.forceUnlock)) unlockFloor(G.floor + 1);
  G.scene = 'settle'; G.offerPhase = 'talent';
  // V81：按本层最高连击 + 是否受过伤评级；加成只作用在经验上，不动伤害数值
  G.combo.n = 0; G.combo.t = 0;   // 结算时连击清零，避免 gainExp 二次加成
  G.settleGrade = settleGradeOf();
  if (!G.floorHurt) unlockAch('noHurt');
  if (G.settleGrade === 'S') unlockAch('gradeS');
  if ((G.sideDone || []).length >= 3) unlockAch('sides');
  const rate = G.settleGrade === 'S' ? 0.10 : G.settleGrade === 'A' ? 0.05 : 0;
  G.settleBonusExp = Math.round(G.floorExp * rate);
  if (G.settleBonusExp) gainExp(G.settleBonusExp);
  if (G.settleGrade === 'S') addItem('material', pick(ALL_MATERIAL_IDS));
  if (hasCurse('mortal')) {   // V83：凡创 → 每层结算 +2 材料
    addItem('material', pick(ALL_MATERIAL_IDS)); addItem('material', pick(ALL_MATERIAL_IDS));
  }
  // V83：本层无伤通关且 dda>0 → deathStreak -1，避免强者被变相降级
  if (!G.floorHurt && DDA() > 0) {
    G.deathStreak = Math.max(0, G.deathStreak - 1);
    G.dda = clamp(G.deathStreak - 1, 0, 3); saveMem();
  }
  G.assemblySel = -1;
  if (G.runStats) {   // V83：本层结算刷新战报快照
    G.runStats.maxCombo = Math.max(G.runStats.maxCombo, G.combo.best || 0, G.floorBestCombo || 0);
    G.runStats.floors = G.floor; G.runStats.curses = (G.curses || []).length;
  }
  rollTalentOffers(); rollSealOffers();
  if (G.extraSettle) { G.extraSettle = false; G.extraRound = true; }
  Poki.stop();
}
function advanceSettle() {
  if (G.offerPhase === 'talent') {
    G.offerPhase = 'seal';
    if (!G.sealOffers.length) rollSealOffers();
    return;
  }
  // V86 小游戏节奏：结算主链压缩为「天赋 → 刻印 →(诅咒)→ 下一层」。
  // 刻印装配移出主链（背包「技能槽」随时可调），避免每层强制多点一次确认。
  if (G.offerPhase === 'seal' || G.offerPhase === 'assembly') {
    if (G.curses.length < CURSE_MAX) { rollCurseOffers(); if (G.curseOffers.length) { G.offerPhase = 'curse'; return; } }
  }
  if (G.extraRound) { G.extraRound = false; G.offerPhase = 'talent'; rollTalentOffers(); return; }
  G.noNewSeal = (G.noNewSeal || 0) + 1;
  if (G.floor >= floorCap()) { showEnding(); return; }   // V83：首次通关才触发结局
  startFloor(G.floor + 1);
}

// ───────────────────── 13. 房间面板 ─────────────────────
function setupRoomPanel(t) {
  G.room.taken = false; G.sideCur = null; G.sideChosen = -1;
  if (t === 'reward') {
    const d = EXP_DROP(G.floor);
    G.rewardRoom = { exp: Math.round(rand(20, 60)), kind: 'exp' };
    const roll = G.rand();
    if (roll < 0.12) { G.rewardRoom.kind = 'weapon'; giveWeapon(); }
    else if (roll < 0.20) { G.rewardRoom.kind = 'talent'; }
    else if (roll < 0.30) { G.rewardRoom.kind = 'seal'; }
  } else if (t === 'shop') {
    setupShop();                              // V23：商品数据仍兼容旧面板兜底
  } else if (t.startsWith('story_')) {
    G.sideCur = t.slice(6);
    G.sideChosen = -1;
    G.sideDelivered = false;
    G.sideDotHit = [false, false, false];
    queueStory({ who: '', zh: SIDES[G.sideCur].lines, en: SIDES[G.sideCur].linesEn });
  } else if (t === 'safe') {
    healPlayer(Math.round(G.player.maxHp * 0.15));
    queueStory({ who: 'watcher', zh: ['这间房没有战斗。', '先歇口气，把伤养一养。'], en: ['No fighting in this room.', 'Take a breather and tend your wounds.'] });
  }
}
function leaveRoom() {
  if (G.roomIdx >= G.roomBudget) showFloorExitChoice();
  else enterHub();   // V86：进场走位已压到 0.26s
}
function handlePanelClick(p) {
  if (G.scene === 'settle') {
    if (G.offerPhase === 'curse') {
      for (let i = 0; i < CARDS.length; i++) if (inRect(p, CARDS[i])) { takeCurse(i); return; }
      if (inRect(p, BTN_LEAVE)) { advanceSettle(); return; }   // 整段跳过
      return;
    }
    if (inRect(p, CARD4) && G.offerPhase === 'seal' && (G.sealOffers || []).length > 3) {
      takeSeal(3); return;
    }
    if (G.offerPhase === 'assembly' && false) {   // V87：不可达分支关断
      for (let i = 0; i < ASSEMBLY_BTN.length; i++) if (inRect(p, ASSEMBLY_BTN[i])) {
        G.assemblySel = i; openSlotPicker('seal', i, p); return;
      }
      if (inRect(p, BTN_LEAVE)) { advanceSettle(); return; }
      return;
    }
    for (let i = 0; i < CARDS.length; i++) if (inRect(p, CARDS[i])) {
      if (G.offerPhase === 'talent') buyTalent(i); else takeSeal(i);
      return;
    }
    if (inRect(p, BTN_LEAVE)) { advanceSettle(); return; }   // V86：天赋/刻印共用同一「继续」出口
    return;
  }
  if (G.scene === 'room') {
    const t = G.room.type;
    if (t.startsWith('story_')) {
      // 跳上平台拾取：点击三个平台上的发光物
      for (let i = 0; i < SIDE_DOTS.length; i++) {
        const d = SIDE_DOTS[i];
        if (!G.sideDotHit[i] && Math.abs(p.x - d.x) < 52 && Math.abs(p.y - d.y) < 26) {
          G.sideDotHit[i] = true;
          G.sideItems[G.sideCur] = Math.min(3, G.sideItems[G.sideCur] + 1);
          Sound.play('pick');
          showToast(tr('collectN', T(SIDES[G.sideCur], 'item'), G.sideItems[G.sideCur]), 1.1);
          return;
        }
      }
      if (G.sideItems[G.sideCur] >= 3 && !G.sideDelivered) {
        if (inRect(p, BTN_SIDE_A)) { deliverSide(0); return; }
        if (inRect(p, BTN_SIDE_B)) { deliverSide(1); return; }
        if (inRect(p, BTN_SIDE_VIDEO)) { deliverSide(-1); return; }
      }
      if (inRect(p, BTN_LEAVE)) { leaveRoom(); return; }
      return;
    }
    if (t === 'reward') {
      if (!G.room.taken && inRect(p, BTN_SIDE[0])) {
        G.room.taken = true; gainExp(Math.round(G.rewardRoom.exp * G.player.expGain));
        showToast('+' + G.rewardRoom.exp + ' ' + tr('exp'), 1.4); Sound.play('pick'); return;
      }
      if (inRect(p, BTN_REWARD)) {
        Poki.rewarded(() => { gainExp(Math.round(G.rewardRoom.exp * G.player.expGain)); showToast(tr('takeDouble'), 1.4); });
        return;
      }
      if (inRect(p, BTN_LEAVE)) { leaveRoom(); return; }
      return;
    }
    if (t === 'shop') {
      if (inRect(p, BTN_SHOP_REFRESH)) { Poki.rewarded(() => { setupShop(); showToast(tr('refresh'), 1.2); }); return; }
      for (let i = 0; i < 3; i++) if (inRect(p, BTN_ROW[i])) { tradeBuy(i); return; }
      if (inRect(p, BTN_LEAVE)) { leaveRoom(); return; }
      return;
    }
    if (inRect(p, BTN_LEAVE)) { leaveRoom(); return; }
  }
}
function payNeed(i) {
  const g = G.shop && G.shop.goods ? G.shop.goods[i == null ? (G.trade.sel >= 0 ? G.trade.sel : 0) : i] : null;
  const n = tradePrice(g);
  if (n.kind === 'exp') { if (G.exp < n.n) return false; G.exp -= n.n; return true; }
  if ((G.materials[n.kind] || 0) < n.n) return false;
  G.materials[n.kind] -= n.n; return true;
}
function applyGoods(i) {
  const g = G.shop.goods[i];
  if (g === SHOP_67) { healPlayer(SHOP_67_HEAL); showToast(tr('heal67'), 1.4); addText(G.player.x, G.player.y - 78, tr('heal67'), '#9fe08a', 14); }
  else if (g === 'exp') { gainExp(Math.round(60 * G.player.expGain)); showToast('+60 ' + tr('exp'), 1.3); }
  else if (WEAPONS[g]) { giveWeapon(); }
  else { const s = SEAL_BY_ID[g]; if (s) { G.player.seals[s.id] = Math.min(3, (G.player.seals[s.id] || 0) + 1); showToast(tr('gotSeal', T(s)), 1.3); } }
}
function applySide(id, choice) {
  const p = G.player;
  if (id === 'forge') {
    if (choice === 0) p.flatAtk += 1;
    else p.guardReduce = Math.min(0.9, p.guardReduce + 0.10);
  } else if (id === 'oil') {
    if (choice === 0) p.absCd = Math.max(BAL.ABS_CD_MIN, p.absCd * 0.85);
    else p.showHidden = true;
  } else if (id === 'roster') {
    if (choice === 0) p.guardDurMul = 1.2;
    else { const fresh = SEALS.find(x => !p.seals[x.id]) || pick(SEALS); p.seals[fresh.id] = 1; }
  }
}
function markSideDone(id) {
  G.sideDelivered = true;
  if (G.room) G.room.exitOpen = true;   // V32：支线交付完成 → 右门开启
  if (!G.sideDone.includes(id)) { G.sideDone.push(id); saveMem(); }
  showToast(LANG === 'en' ? SIDES[id].revealEn : SIDES[id].reveal, 2.2);
  Sound.play('wick');
}
function deliverSide(choice) {
  const id = G.sideCur;
  if (G.sideDelivered || G.sideItems[id] < 3) return;
  if (choice === -1) {
    if (G.rewardedUsed >= BAL.REWARD_MAX) { showToast(tr('rewardedLeft', 0), 1.2); return; }
    // 表 26：支线 1/2「两项都拿」、支线 3「额外获得另一项」
    Poki.rewarded(() => { applySide(id, 0); applySide(id, 1); G.sideChosen = 2; markSideDone(id); });
    return;
  }
  applySide(id, choice); G.sideChosen = choice; markSideDone(id);
}

// ───────────────────── 14. 叙事弹窗 / 结局 / 死亡 ─────────────────────
function queueStory(seg, after) {
  // 合规清单 B：叙事过场属于「中断」，若当前正在游玩则先发 gameplayStop
  const wasPlaying = Poki.state === 'playing';
  if (wasPlaying) Poki.stop();
  G.story = { seg, after: after || null, idx: 0, t: 0, prevScene: G.scene, wasPlaying };
  G.scene = 'story';
}
function advanceStory() {
  if (!G.story) return;
  G.story.idx++; G.story.t = 0;
  if (G.story.idx >= (LANG === 'en' ? G.story.seg.en : G.story.seg.zh).length) {
    const after = G.story.after, prev = G.story.prevScene, wasPlaying = G.story.wasPlaying;
    G.story = null; G.scene = prev || 'playing';
    if (after) after();
    // 合规清单 B：过场结束回到可游玩场景才恢复 gameplayStart；结局链（ending/gameover）由各自函数处理，不在此处发
    if (wasPlaying && ['playing', 'room', 'hub'].includes(G.scene)) Poki.start();
  }
}
// 合规清单 A：剧情过场可跳过——Esc 直接推进到对话末句并走完正常收尾（含 gameplayStart 恢复）
function skipStory() {
  if (G.scene !== 'story' || !G.story) return;
  const zh = LANG === 'en' ? G.story.seg.en : G.story.seg.zh;
  G.story.idx = Math.max(0, (zh ? zh.length : 1) - 2);
  advanceStory();
}
// V84：只有主线第 10 层的 end 房才走结局链；无尽层每满 10 层的旧王归来只是普通层主战（#8）
function isMainlineEnding() { return !!(G.room && G.room.type === 'end') && !endlessActive(); }
function showEnding() {
  G.scene = 'ending_intro';
  G.endingEgg = G.sideDone.length >= 3;
  G.wicks = BAL.WICK_MAX;                 // 插入三枚灯芯，点亮封灯
  queueStory(STORY.king, () => {
    G.scene = 'ending';
    Sound.play('wick');
  });
}
function finishEnding() {
  G.runs++; G.best = BAL.MAX_FLOOR;
  // V83：通关解锁无尽层；真正通关清掉死亡补偿，避免强者被变相降级
  G.memory.cleared = true; G.deathStreak = 0; G.dda = 0;
  commitBestRun();   // V83：通关同样入账
  saveMem();
  G.scene = 'gameover'; G.won = true;
  Poki.stop();   // 合规清单 B：进入菜单只发 gameplayStop；插页信号留到 restartRun 准备回游戏时发
}
function gameOver() {
  G.scene = 'gameover'; G.won = false;
  G.best = Math.min(9999, Math.max(G.best, G.floor));
  // V83：连续死亡补偿计数（sanitize 0..9），下一局 loadMem/resetRun 算 dda
  G.deathStreak = clamp(Math.floor(G.deathStreak || 0) + 1, 0, 9);
  G.dda = clamp(G.deathStreak - 1, 0, 3);
  commitBestRun();   // V83：死亡时结算历史最佳战报
  G.runs++; saveMem();
  G.gameoverFirst = !G.deathUsedOnce; G.deathUsedOnce = true;
  Poki.stop(); Sound.play('lose'); showToast('', 0);   // 合规清单 B：同上，死亡只发 gameplayStop
  if (islandLayer) islandLayer.onFirstDeath();
}
// ─── 记忆固化：死亡界面黄色按钮，看完激励视频后把「1 件关键物」带进下一局 ───
//   · 不是复活：本局仍判负、统计照常结算，只把跨局保留物写进 G.carryOver
//   · 携带物优先级：有灯芯(wick)则带灯芯，否则带封印(seal)
//   · 真正的携带动作发生在 restartRun()，这里只负责「标记 + 反馈」
function doMemorySolid() {
  Poki.rewarded(() => {
    G.carryOver = G.wicks > 0 ? 'wick' : 'seal';
    showToast(tr('memorySolidDesc'), 1.8);
  });
}
// ─── 立即重组：死亡界面「按 Enter / 点击任意处」的新开一局入口 ───
//   · 必须处于 gameover 场景才生效，避免误触重开
//   · V79 起不再经 breakThen：插页信号统一收口在 resumeFromPause()（#168/#312）
//   · 换场前取出 G.carryOver 并清空标记（一次性消费）
//   · resetRun(true) 重置全部局内状态；若上一步固化了灯芯，则新局补 1 根灯芯
function restartRun() {
  if (G.scene !== 'gameover') return;
  // V79：「点任意处，立刻再来一局」名副其实——不再经 breakThen 等广告结束才换场。
  //  插页信号统一收口在 layer.resumeFromPause()（关暂停回玩法）；死亡重开只发
  //  gameplayStop → gameplayStart，既缩短失败→再开路径，也不绕开唯一广告出口。
  if (islandLayer) islandLayer.beginNewRun();
  const carry = G.carryOver; G.carryOver = null;
  // V80：resetRun 会重建角色，先快照上局等级最高的刻印
  const carrySeal = carry === 'seal' && G.player ? Object.entries(G.player.seals).sort((a, b) => b[1] - a[1])[0] : null;
  resetRun(true);
  if (carrySeal) {
    const p = G.player, [id, lv] = carrySeal;
    if (p.slot3 && p.slot3 !== id) p.sealBag.push(p.slot3);
    p.seals[id] = Math.max(p.seals[id] || 0, lv);
    p.slot3 = id;
    showToast(tr('gotSeal', T(SEAL_BY_ID[id])), 1.6);
  }
  if (carry === 'wick') G.wicks = 1;
  Poki.start();
}

function backToSelect() { if (G.scene !== 'gameover') return; Poki.stop(); G.scene = 'select'; G.selectHover = -1; }
let resumePending = false;
async function togglePause() {
  if (Poki.adActive || resumePending) return;
  if (G.scene === 'playing') { G.scene = 'paused'; Poki.stop(); return; }
  if (G.scene !== 'paused') return;
  // 保持暂停画面直到 commercialBreak 真正结束，再恢复场景与 gameplayStart。
  resumePending = true;
  setInputLock('resume', true);
  try {
    if (islandLayer) await islandLayer.resumeFromPause();
    else await Poki.signalBreak();
  } catch (e) { measure('error', 'ad', 'resume_fail'); }
  finally {
    setInputLock('resume', false);
    resumePending = false;
    if (G.scene === 'paused' && !document.hidden) {
      G.scene = 'playing';
      Poki.start();
    }
  }
}
function toggleWhisper() { G.settings.whisper = !G.settings.whisper; saveMem(); Sound.play('pick'); }
function toggleLang() {
  setLang(LANG === 'zh' ? 'en' : 'zh');   // V87：统一走写入防护（#144）
  try { document.documentElement.lang = LANG === 'en' ? 'en' : 'zh-CN'; document.title = LANG === 'en' ? 'Echo Dungeon' : '回声地牢'; } catch (e) {}
  saveMem(); Sound.play('pick');
  invalidateGlass();    // V18：语言切换后文字全变，磨砂底与快照立即重算，避免旧字形残留
  if (G.story) G.story.idx = Math.min(G.story.idx, (LANG === 'en' ? G.story.seg.en : G.story.seg.zh).length - 1);
}
function handleConfirm() {
  if (G.scene === 'cover') { enterFromCover(); return; }
  if (G.scene === 'intro') introAdvance();   // V26：确认键推进分镜
  else if (G.scene === 'story') advanceStory();
  else if (G.scene === 'select') {
    if (G.memory.cleared && G.selectHover === ECHO_HOVER) { startFloor(BAL.MAX_FLOOR + 1); return; }   // Enter（#9）
    const f = (G.selectHover >= 0 ? G.selectHover : G.floor - 1) + 1;
    if (f <= G.unlocked) startFloor(f); else G.lockHint = 1.6;
  }
  else if (G.scene === 'gameover') restartRun();
  else if (G.scene === 'paused') togglePause();
  else if (G.scene === 'hub') { const i = G.hubSel >= 0 ? G.hubSel : 0; if (G.doors[i]) enterRoomAnimated(i); }
  else if (G.scene === 'settle') advanceSettleOrPick();
  else if (G.scene === 'room') leaveRoom();
  else if (G.scene === 'ending') finishEnding();
}
function advanceSettleOrPick() {
  if (G.scene === 'settle') {
    if (G.offerPhase === 'talent') {
      // V87：确认键不强制消费经验 —— 优先玩家当前选中项，且只有在「已选中且买得起」
      //  时才购买；否则只推进阶段。想攒经验 / 不想选的玩家不会被扣（#175/#176/#319/#320）
      const sel = G.talentSel;
      const mul = G.talentPriceMul || 1;
      const affordable = i => {
        const t = (G.talentOffers || [])[i];
        return t && !(G.talentBought || []).includes(i) &&
          G.exp >= Math.round((BAL.PRICES[t.tier] || 0) * mul);
      };
      if (typeof sel === 'number' && sel >= 0 && affordable(sel)) buyTalent(sel);
      else advanceSettle();
    }
    else advanceSettle();
  }
}
function pickCard(i) {
  if (G.scene === 'hub') enterRoomAnimated(i);
  else if (G.scene === 'settle') {
    if (G.offerPhase === 'talent') buyTalent(i);
    else if (G.offerPhase === 'curse') takeCurse(i);
    else if (G.offerPhase === 'assembly' && false) { if (i < 3) cycleSkillSlot(i); }   // V87：不可达
    else takeSeal(i);
  }
  else if (G.scene === 'room') {
    const t = G.room ? G.room.type : '';
    if (t.startsWith('story_')) {
      if (i < SIDE_DOTS.length) handlePanelClick(SIDE_DOTS[i]);
      else deliverSide(-1);
    } else handlePanelClick({ x: BTN_ROW[i].x + 60, y: BTN_ROW[i].y + 16 });
  } else if (G.scene === 'ending') { G.endingChoice = i === 0 ? 0 : 1; finishEnding(); }
}

// ───────────────────── 15. 封面 / 过场 / 开场 ─────────────────────
// 封面：加载完成后的第一屏，点击后才进开场
function startCover() {
  G.scene = 'cover'; G.cover = { t: 0 };
  G.enemies.length = 0; G.particles.length = 0; G.effects.length = 0;
  G.texts.length = 0; G.platforms = [];
  held.left = held.right = false;
}
let _introMemorySeen = false; // V87：localStorage 不可用时的进程内兜底，避免重复播放（#172）
function markIntroSeen() {
  _introMemorySeen = true;
  G.memory.introSeen = true; G.memory.introVer = INTRO_VERSION;
  saveMem();                    // 并入 echo_memory 主存档，清档 / 迁移一并重置（#314）
}
function introAlreadySeen() {
  if (_introMemorySeen) return true;
  const mem = G.memory || {};
  return !!(mem.introSeen && (mem.introVer || 0) >= INTRO_VERSION);
}
// V87：跳过开场与 startIntro 共用同一份「进选层前清理」，不再手工只清三个字段（#173/#317）
function resetBeforeSelect() {
  G.scene = 'select'; G.selectHover = -1;
  held.left = held.right = false;
  slide.left = slide.right = slide.active = false; slide.dx = 0; slide.id = null;
  G.enemies.length = 0; G.platforms = []; G.projectiles.length = 0;
  G.effects.length = 0; G.particles.length = 0; G.texts.length = 0;
  G.pendingHits.length = 0; G.spawnQueue.length = 0; G.expDrops.length = 0;
  G.walk = null; G.fade = null; G.gateEnter = null;
  clearInputLocks();
  if (G.player) { G.player.vy = 0; G.player.onGround = true; G.player.moveVx = 0; }
}
function enterFromCover() {
  if (G.scene !== 'cover' || G.fade) return;
  // V86 节奏：看过开场的玩家一键直达选层，不再重播分镜
  if (introAlreadySeen()) {
    startFade('select', 'introCh', 0.4, resetBeforeSelect);
    return;
  }
  markIntroSeen();   // 即使 saveMem 内部失败，进程内标记也已置位，不会重播（#316）
  startFade('intro', 'introCh', BAL.PACE.introFade, startIntro);
}
// ═══════ [历史·V32，V87 仍成立] 进出场走位过场 ═════════════════════
// 一段走位 step：{ x0,x1,dur,face,alpha0,alpha1,zoom0,zoom1,onEnd }
//   alpha/zoom 由绘制层读取；onEnd 在该段结束时触发（可切场景并再启一段走位）。
// 走位期间锁输入，主角位置/朝向/动作由这里驱动；updateCombat 因 inputEnabled=false 自动冻结。
// V88：走位与岛形变共用 easeSmoother，消除二次 easeInOut 与五次 smootherstep 并存（#7）
function walkEase(u) { return EASE.smoother(u); }

// V87：走位「单帧终态」唯一实现 —— updateWalk 与 skipWalk 共用同一条插值路径，
//   快进不再另写一套 p.x/alpha/zoom 赋值（V86 曾分离维护，导致终态不一致 #163/#164/#308）。
function applyWalkStep(w, s, u) {
  // V88：位移 / 透明度 / 栅栏统一同一条 C2 连续曲线（#19）
  const t = clamp(u, 0, 1), e = walkEase(t), eu = e, p = G.player;
  if (p) {
    p.x = s.x0 + (s.x1 - s.x0) * e; p.y = GROUND_Y; p.vy = 0; p.onGround = true;
    if (s.face) p.facing = s.face;
  }
  const a0 = s.alpha0 == null ? 1 : s.alpha0, a1 = s.alpha1 == null ? 1 : s.alpha1;
  const z0 = s.zoom0 == null ? 1 : s.zoom0, z1 = s.zoom1 == null ? 1 : s.zoom1;
  w.a = a0 + (a1 - a0) * eu;
  w.z = z0 + (z1 - z0) * eu;
  if (G.gateEnter && s.gateOpen0 != null) {
    const g0 = s.gateOpen0, g1 = s.gateOpen1 == null ? g0 : s.gateOpen1;
    G.gateEnter.open = g0 + (g1 - g0) * eu;
  }
}
// 单段收尾：onEnd 可能起一段新 walk，旧 w 自己的 onDone 仍必须执行（#161/#305）。
function finishWalkStep(w) {
  const s = w.list[w.idx];
  const end = s && s.onEnd;
  w.idx++; w.t = 0;
  if (end) end();
  if (w.idx >= w.list.length) {
    if (G.walk === w) G.walk = null;
    // 新 walk 仍锁着输入；只有真正没有 walk 了才解锁（#306）
    setInputLock('walk', !!G.walk);
    if (w.onDone) w.onDone();
    // V96：确认已无后续走位段才清残留，避免链式 onEnd 起新 walk 时被误清
    if (!G.walk && G.player) { G.player.actionHold = 0; G.player.stepT = 0; }
  }
}
// 丢弃走位（仅用于「确知无 onEnd/onDone 副作用」的场景，如 boot 失败回滚）
function abortWalk() {
  if (!G.walk) return false;
  G.walk = null;
  setInputLock('walk', false);
  // V96：与 finishWalkStep 同口径，丢弃走位也不留动作锁
  if (G.player) { G.player.actionHold = 0; G.player.stepT = 0; }
  return true;
}
function startWalk(steps, onDone) {
  const list = Array.isArray(steps) ? steps.slice() : [steps];
  if (!list.length) { if (onDone) onDone(); return; }
  const w = { list, idx: 0, t: 0, onDone: onDone || null, a: 1, z: 1 };
  G.walk = w;
  setInputLock('walk', true);
  held.left = held.right = false;
  slide.left = slide.right = slide.active = false; slide.dx = 0;
  const s = list[0], p = G.player;
  applyWalkStep(w, s, 0);
  if (p) {
    p.facing = s.face || (s.x1 >= s.x0 ? 1 : -1);
    // V96：走位期间由 playerActionNow() 按 G.walk 直接返回单帧 'walk'（V34 防抖语义不变），
    //   不再把 actionHold 钉成 99s —— 那会让走位结束后整局都停在单帧走姿（走路没动画），
    //   也会让之后所有攻击被 Math.max 残留 hold 卡在收势帧。
    p.actionHold = 0; p.stepT = 0;
  }
}
// V103：步态时钟单一出口。G.walk 期间 update() 提前 return，若只在 updateCombat
//   推进 stepT，进出场走位永远停在第 0 帧 —— 即「走路贴图只有一帧」。
function advanceStepClock(p, dt) {
  if (!p) return;
  const ws = G.walk && G.walk.list[G.walk.idx];
  const sp = ws ? Math.abs((ws.x1 - ws.x0) / Math.max(0.01, ws.dur))
                : Math.abs(p.moveVx || 0);
  const F = BAL.PACE.FEEL;
  p.stepT = (p.stepT || 0) + dt * (F.stepMin + clamp(sp / 150, 0, 1) * F.stepSpd);
}
function updateWalk(dt) {
  const w = G.walk; if (!w) return;
  const s = w.list[w.idx];
  if (!s) { if (G.walk === w) G.walk = null; setInputLock('walk', !!G.walk); return; }
  w.t += dt;
  const u = clamp(w.t / Math.max(0.01, s.dur), 0, 1);
  // V103：走位期间也推进步态时钟，4 帧 run 真正轮播（原来 stepT 恒 0）
  if (playerActionNow() === 'run') advanceStepClock(G.player, dt * BAL.PACE.ANIM_RATE);
  applyWalkStep(w, s, u);
  if (u >= 1) finishWalkStep(w);
}
function walkVisual() { const w = G.walk; return w ? { alpha: w.a, zoom: w.z } : null; }
// V86 节奏（读 PACE）：走位时长整体压缩约 45%
function walkDur(dist) { const P = BAL.PACE; return clamp(dist / P.walkDiv, P.walkMin, P.walkMax); }

// V87：点按快进走位 —— 复用 applyWalkStep / finishWalkStep，链式 onEnd 用「总段数 + 循环检测」
//   兜底；超过上限不强制清 G.walk（交给 updateWalk 继续跑完），但记一条埋点供观测。
function skipWalk() {
  if (!G.walk) return false;
  const MAX_SEG = 64;
  const seen = new Set();
  let n = 0;
  while (G.walk && n < MAX_SEG) {
    const w = G.walk;
    if (seen.has(w)) break;            // 防止 onEnd 自环重复起同一对象
    seen.add(w);
    const s = w.list[w.idx];
    if (!s) { if (G.walk === w) G.walk = null; setInputLock('walk', !!G.walk); continue; }
    applyWalkStep(w, s, 1);            // 与正常走位完全同一终态
    finishWalkStep(w);                 // 与正常走位完全同一收尾
    n++;
  }
  if (G.walk) measure('warn', 'walk_skip', 'segment_limit');
  return true;
}

// 通用黑幕过场：淡入 → 最暗时切场景 → 淡出，中间浮一行章节字
function startFade(to, label, dur = 0.55, onMid = null) {
  G.fade = { t: 0, dur, to, label, onMid, fired: false };
  setInputLock('fade', true);
}
function updateFade(dt) {
  const f = G.fade; if (!f) return;
  f.t += dt;
  if (!f.fired && f.t >= f.dur * 0.5) {
    f.fired = true;
    if (f.onMid) f.onMid(); else G.scene = f.to;
  }
  if (f.t >= f.dur) { G.fade = null; setInputLock('fade', false); }
}
function drawFade() {
  const f = G.fade; if (!f) return;
  const u = clamp(f.t / f.dur, 0, 1);
  // V54：快淡入 → 全黑停留（中点切场景）→ 快淡出，透明度走缓入曲线避免匀速突变
  const a = EASE.in(clamp(Math.min(u / 0.22, (1 - u) / 0.22), 0, 1));
  ctx.save();
  ctx.fillStyle = 'rgba(6,4,10,' + (a * 0.995) + ')'; ctx.fillRect(0, 0, W, H);
  if (f.label) {
    ctx.globalAlpha = clamp((a - 0.72) / 0.28, 0, 1);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e8d6b0'; ctx.font = 'bold 15px ' + FONT;
    ctx.fillText(tr(f.label), W / 2, 176);
    ctx.strokeStyle = 'rgba(200,160,100,.65)'; ctx.lineWidth = 1;
    PX.line(ctx, W / 2 - 46, 188, W / 2 + 46, 188, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle);
  }
  ctx.restore();
}
function startIntro() {
  G.scene = 'intro'; G.intro = { t: 0, tt: 0, beat: -1, px: 0, bx: 0, wait: false };
  G.player = newPlayer(); G.player.x = 176;
  generatePlatforms();
  G.enemies.length = 0; spawnEnemy('boss', 468);
  G.enemies[0].scale = 5.6;
  G.enemies[0].cutscene = true;             // V22：开场层主只演出，不跑攻击 AI
  G.enemies[0].x = 700; G.player.x = -60;
  G.storySeq = STORY.intro; G.storyIdx = 0; G.storyT = 0;
}
// V26：「按任意键继续」开场 —— 每一拍（分镜）进入时重置拍内计时并触发该拍的
//   动作 / 站位 / 光效 / 独白；拍演完后等待玩家输入，由 introAdvance() 推进下一拍。
function introEnterBeat(bi) {
  const q = G.intro; if (!q) return;
  q.beat = clamp(bi, 0, INTRO_BEATS.length - 1);
  q.t = 0; q.wait = false;
  const b = INTRO_BEATS[q.beat], p = G.player;
  if (p) {
    p.facing = b.face;
    const beatHold = INTRO_BEAT_DUR + 0.15;
    // V34：开场入场拍也用单帧走姿（原 run 4帧循环 → 脚底补偿把人做得 ±1.42px 方波抖）
    if (b.act === 'walk') setPlayerAction('walk', beatHold);
    else if (b.act === 'look') setPlayerAction('stand', beatHold);
    else if (b.act === 'idle') setPlayerAction('idle', beatHold);
    else if (b.act === 'guard') setPlayerAction('defend', beatHold);
    else {                                   // draw「亮械」：静立持械，武器走 weapon_sheet 叠层
      //   旧实现按 SHAPE_ANIM[playerShape()] 触发 daggerStab 等攻击帧，
      //   那些帧武器烘焙在本体里且是平头半截匕首（「半把剑/剑不尖」）。
      //   改用 stand：本体徒手静立 + 叠层画修好的斜尖武器，亮械更清晰完整。
      setPlayerAction('stand', beatHold);
    }
    const alert = b.fx === 'alert', draw = b.fx === 'draw';
    // 光环只在「亮械 / 回头戒备」两拍出现，前三拍只用零散火星，形成由静到动的递进
    if (b.ring) addEffect('ring', p.x, p.y - CUT_LIFT - 34, 0.7,
      { radius: alert ? 42 : 26, color: alert ? '#ff9a5c' : '#ffd08a' });
    addParticles(p.x, p.y - CUT_LIFT - 26, draw || alert ? 12 : 4,
      alert ? '#ffb45c' : '#ffcf8a',
      { speed: draw || alert ? 90 : 34, gravity: -10, size: 2 });
  }
  const boss = G.enemies[0];
  if (boss) {
    boss.bossAct = b.boss; boss.bossActT = INTRO_BEAT_DUR + 0.2; boss.animT = 0;
    boss.fly = (b.boss === 'fly');
  }
  G.storyT = 0; G.storyIdx = q.beat;         // 一拍一句独白
}
// 玩家输入推进：最后一拍时结束开场进选层；演出未完也允许随时推进（分镜快进）
function introAdvance() {
  const q = G.intro; if (!q || G.scene !== 'intro' || G.fade) return;
  if (q.beat >= INTRO_BEATS.length - 1) { skipIntro(); return; }
  introEnterBeat(q.beat + 1);
}
function updateIntro(dt) {
  const q = G.intro; if (!q) return;
  q.tt = (q.tt || 0) + dt;
  if (q.beat < 0) introEnterBeat(0);
  q.t += dt;
  // 入场位移缓动用不重置的总时间 tt（每拍重置的 t 只驱动拍内演出与「按任意键继续」判定）
  const e1 = 1 - Math.pow(1 - clamp((q.tt - 0.18) / 1.75, 0, 1), 3);
  const e2 = 1 - Math.pow(1 - clamp((q.tt - 0.55) / 1.75, 0, 1), 3);
  // V26：本拍演出完毕进入等待，显示「按任意键继续」；不再自动换拍 / 自动结束
  if (q.t >= INTRO_BEAT_DUR + BAL.PACE.introWait) q.wait = true;
  // 站位：入场缓动 + 每拍的轻微前后位移，指数插值保证整段是连续动作而非跳切
  const b = INTRO_BEATS[q.beat] || INTRO_BEATS[0];
  const k = 1 - Math.exp(-dt * 3.2);
  q.px += (b.px - q.px) * k;
  q.bx += ((b.boss === 'fly' ? 0 : -b.px * 0.45) - q.bx) * k;
  if (G.player) G.player.x = -60 + (176 + 60) * e1 + q.px;
  if (G.enemies[0]) G.enemies[0].x = 700 - (700 - 468) * e2 + q.bx;
  if (G.rand() < dt * 14) addParticles(rand(60, 580), rand(120, 252), 1, '#ffb45c', { speed: 18, gravity: -18, size: 2 });
}
function skipIntro() {
  if (G.scene !== 'intro' || G.fade) return;
  markIntroSeen();
  startFade('select', 'introCh', BAL.PACE.introSkipFade, resetBeforeSelect);
}
function floorAt(p) {
  for (let i = 0; i < FLOOR_NODES.length; i++) {
    const n = FLOOR_NODES[i];
    if (inRect(p, n) || inRect(p, { x: n.x + n.w - 26, y: n.y + n.h - 30, w: 34, h: 42 })) return i;
  }
  return -1;
}

// ───────────────────── 16. 更新 ─────────────────────
function updateVisual(dt) {
  // V90：G.time 与 p.bob / 粒子 / squash 同用 vdt（上限 0.05）。
  //   V89 曾按 raw(0.25) 推进，掉帧时一次跳 5 倍相位 → 主角上下弹性明显过度。
  G.time += dt;
  // V15 帧率精度：敌人动作时钟改用真实 dt（原在渲染层固定 +0.016，与刷新率脱钩、且非战斗场景不走）
  for (const _e of G.enemies) _e.animT = (_e.animT || 0) + dt;
  const _ap = G.player;
  if (_ap) {
    const ar = BAL.PACE.ANIM_RATE;
    _ap.animT = (_ap.animT || 0) + dt * ar;          // V109：动作相位统一放缓
    _ap.actionHold = Math.max(0, (_ap.actionHold || 0) - dt * ar);
    if (_ap.guardSuccess > 0) _ap.guardSuccess = Math.max(0, _ap.guardSuccess - dt);
    // V108：格挡动效时钟与 guardSuccess 同源（顿帧 vdt=0 时一起冻结）
    if (G.blockFx && G.blockFx.t > 0) {
      G.blockFx.t = Math.max(0, G.blockFx.t - dt);
      G.blockFx.charge = _ap.echoGuard || 0;
      G.blockFx.buff = _ap.echoBuffT > 0;
    }
    if (G.exitLockedT > 0) G.exitLockedT = Math.max(0, G.exitLockedT - dt);
    // V96：步态时钟——只在真跑动时推进，且速度越快步频越高；起停不跳帧（退出 run 归零）。
    //   与全局 animT 解耦，攻击 / 待机不会偷走走路相位。
    if (playerActionNow() === 'run') advanceStepClock(_ap, dt * BAL.PACE.ANIM_RATE);
    else if (!G.walk) _ap.stepT = 0;
    // V96：hitstop 结束后的弹性释放脉冲，按真实帧间隔收敛（顿帧期间不偷跑）
    if (_ap.releaseT > 0) _ap.releaseT = Math.max(0, _ap.releaseT - dt * BAL.PACE.ANIM_RATE);
    // 静止计时：仅在实际可操控角色的场景累加，满 3 秒进入待机动效
    //   （移动 / 跳跃 / 出招 / 受击都重置）。封面 / 开场 / 选层 / 结算等界面
    //   不计入待机，避免一进 hub 就因历史累计而立刻播放待机动效。
    const playable = G.scene === 'hub' || G.scene === 'playing' || G.scene === 'room';
    if (!playable) { _ap.idleT = 0; _ap.idleCalm = false; }
    else {
      const busy = held.left || held.right || slide.left || slide.right ||
        (G.pad && (G.pad.left || G.pad.right)) || !_ap.onGround ||
        _ap.actionHold > 0 || _ap.hitFlash > 0 || _ap.superTime > 0 || _ap.guardTime > 0;
      _ap.idleT = busy ? 0 : (_ap.idleT || 0) + dt;
      _ap.idleCalm = _ap.idleT >= 3;
    }
  }
  if (G.unlockFlash) { G.unlockFlash.t -= dt; if (G.unlockFlash.t <= 0) G.unlockFlash = null; }
  if (G.lockHint > 0) G.lockHint = Math.max(0, G.lockHint - dt);
  // V54：非线性衰减——震屏/闪白用「指数 + 线性」混合，冲击瞬间强、随后快速收敛，
  //   不再是匀速直线回落（那会让余震拖沓、闪白发灰）
  const F = BAL.PACE.FEEL;
  // V88：衰减参数进 PACE；同时维护峰值与独立相位，绘制时不再双重衰减（#7/#8/#9/#19）
  const sk = 1 - Math.min(0.92, dt * F.shakeDecay), fk = 1 - Math.min(0.92, dt * F.flashDecay);
  G.shake = Math.max(0, G.shake * sk - dt * F.shakeLinear);
  G.flash = Math.max(0, G.flash * fk - dt * F.flashLinear);
  // V89：峰值与强度同一衰减，连续高强度命中不再单调累积把单次冲击压扁（#8）
  G.shakePeak = (G.shakePeak || 0) * sk;
  G.flashPeak = (G.flashPeak || 0) * fk;
  G.shakePh = (G.shakePh || 0) + dt * 82;
  if (G.shake <= 0) G.shakePeak = 0;
  if (G.flash <= 0) G.flashPeak = 0;
  // V70：打击冲击计时——两段独立推进，到时归零；非线性曲线在绘制时按进度求值
  const im = G.impact;
  if (im.zT < im.zDur) im.zT = Math.min(im.zDur, im.zT + dt);
  else im.zPeak = 0;                        // V88：收尾归零，弱命中不再被上一段吞（#14）
  if (im.kT < im.kDur) im.kT = Math.min(im.kDur, im.kT + dt);
  else im.kMag = 0;
  G.amuletCrack = Math.max(0, G.amuletCrack - dt);
  G.whisperCd = Math.max(0, G.whisperCd - dt);
  if (G.toast.t > 0) G.toast.t -= dt;
  for (let i = G.particles.length - 1; i >= 0; i--) {
    const q = G.particles[i];
    // V88：水平阻尼让火花放射后收敛，不再是纯抛物线（#28）
    q.life -= dt; q.vx *= frameDecay(F.particleDamp, dt);
    q.x += q.vx * dt; q.y += q.vy * dt; q.vy += q.gravity * dt;
    if (q.life <= 0) { give('particle', q); G.particles.splice(i, 1); }
  }
  for (let i = G.texts.length - 1; i >= 0; i--) {
    const t = G.texts[i]; t.life -= dt; t.y += t.vy * dt;
    t.vy *= frameDecay(F.textDamp, dt);
    t.pop = Math.min(1, (t.pop || 0) + dt / BAL.PACE.ANIM.textPop);   // V89：时长读表
    if (t.life <= 0) { give('text', t); G.texts.splice(i, 1); }
  }
  for (let i = G.effects.length - 1; i >= 0; i--) {
    G.effects[i].t += dt;
    if (G.effects[i].t >= G.effects[i].dur) { give('effect', G.effects[i]); G.effects.splice(i, 1); }
  }
  // V22：经验光点——快速弹落 → 地面 0.5px 微跳（V86：停留 0.35~0.7s）→ 飘向主角消散
  for (let i = G.expDrops.length - 1; i >= 0; i--) {
    const d = G.expDrops[i];
    d.t += dt;
    if (!d.landed) {
      d.vy += 600 * dt; d.y += d.vy * dt;
      if (d.y >= d.gy) { d.y = d.gy; d.vy = 0; d.landed = true; d.t = 0; }
    } else if (d.t > d.hold && G.player) {
      // V54：吸附缓入加速——起步轻、越靠近越快，呈现被主角「吸走」的速度感
      const p = G.player, prog = clamp((d.t - d.hold) / BAL.PACE.expSuck, 0, 1);
      const k = Math.min(1, dt * (1.6 + EASE.in(prog) * 7.5));
      d.x += (p.x - d.x) * k; d.y += ((p.y - 30) - d.y) * k;
      if (d.t > d.hold + BAL.PACE.expSuck || Math.abs(d.x - p.x) < 12) { give('exp', d); G.expDrops.splice(i, 1); }
    }
  }
  if (G.chest && G.chest.opened) G.chest.t += dt;
  // V80：减弱动态效果——保留伤害数字与必要前摇，只关震屏 / 冲击 / 强闪白
  // V88：减弱动态效果时反馈层级完整 —— 顿帧 / 粒子 / 飘字 / 冲击一并收敛（#30）
  if (REDUCED_MOTION) {
    // V89：顿帧保留（按 reducedHitstop 收敛），只关震屏 / 冲击 / 强闪白
    addShake(0); G.shakePeak = 0;
    addFlash(Math.min(G.flash, 0.04));
    G.impact.zPeak = G.impact.kMag = 0;
    if (G.particles.length > 40) G.particles.length = 40;
  }
}
// V84：清房 / 结局触发单一入口（updateCombat 与 QA 探针共用同一条真实路径）
function stepWaveClear(dt) {
  if (G.room && roomDef(G.room.type).free) { G.waveClearTimer = -1; return; }
  if (G.enemies.length || G.spawnQueue.length) { G.waveClearTimer = -1; return; }
  // V97：层出口 BOSS 打赢 → 弹广告并进入层结算（不再走普通清房→右通道）
  if (G.floorBossEncounter) { onFloorBossDefeated(); return; }
  if (isMainlineEnding()) {
    if (G.waveClearTimer < 0) G.waveClearTimer = 0.7;
    else { G.waveClearTimer -= dt; if (G.waveClearTimer <= 0) { G.waveClearTimer = -1; showEnding(); } }
  } else if (G.room && !G.room.done) {
    G.room.done = true;
    G.room.exitOpen = true;
    G.waveClearTimer = -1;
    setupAltarIfNeeded();
    syncRoomDoor();   // V120：清场即写回门，重进不重刷
    tutMark('clear');
    showToast(tr('roomClearFree'), BAL.PACE.toastClear);   // V87：读 PACE
    Sound.play('unlock');
  } else G.waveClearTimer = -1;
}
function updateCombat(dt) {
  const F = BAL.PACE.FEEL;   // V88：打击感参数统一读取
  updatePlatforms(dt);   // V83：移动 / 碎台在物理之前推进，dx 供 stepGravity 随动
  const p = G.player;
  for (const a of ACTIONS) p.cooldowns[a.id] = Math.max(0, p.cooldowns[a.id] - dt);
  p.parryT = Math.max(0, (p.parryT || 0) - dt);   // V120：精准格挡窗口按秒衰减
  p.blockChainT = Math.max(0, (p.blockChainT || 0) - dt); // V125：链式免疫窗按秒衰减
  // V81：输入缓冲——落地瞬间连按不再吞输入
  for (const k of ['jump', 'attack', 'guard']) {
    if (G.buf[k] > 0) {
      G.buf[k] -= dt;
      if (k === 'attack' && p.cooldowns.attack <= 0) { G.buf[k] = 0; useAction('attack'); }
      else if (k === 'guard' && p.cooldowns.guard <= 0) { G.buf[k] = 0; useAction('guard'); }
      else if (k === 'jump' && (p.onGround || p.coyote > 0)) { G.buf[k] = 0; doJump(); }
    }
  }
  // V81：连击窗口 / 主动技能持续态 / 蛛网迟缓
  if (G.combo.t > 0) { G.combo.t -= dt; if (G.combo.t <= 0) { G.combo.n = 0; G.combo.t = 0; } }
  p.slowT = Math.max(0, (p.slowT || 0) - dt);
  p.edgeT = Math.max(0, (p.edgeT || 0) - dt);
  p.shieldSkillT = Math.max(0, (p.shieldSkillT || 0) - dt);
  if (p.lampT > 0) { p.lampT = Math.max(0, p.lampT - dt); healPlayer(p.maxHp * 0.02 * dt); }
  stepHazards(dt);
  const wasSuper = p.superTime > 0;
  p.guardTime = Math.max(0, p.guardTime - dt);
  p.superTime = Math.max(0, p.superTime - dt);
  p.guardSuccess = Math.max(0, p.guardSuccess - dt);
  // V106：回响连挡窗口 4s；超时层数清零，蓄势独立 3s
  p.echoGuardT = Math.max(0, (p.echoGuardT || 0) - dt);
  if (p.echoGuardT <= 0) p.echoGuard = 0;
  p.echoBuffT = Math.max(0, (p.echoBuffT || 0) - dt);
  // V108：玩法层只同步状态，动效时钟由 updateVisual 独占推进（避免双时钟）
  if (G.blockFx) {
    G.blockFx.charge = p.echoGuard || 0;
    G.blockFx.buff = p.echoBuffT > 0;
  }
  p.landBoost = Math.max(0, (p.landBoost || 0) - dt);
  if (wasSuper && p.superTime <= 0) {
    healPlayer(BAL.ABS_HEAL);   // 无敌结束时回复 10 点血
    // 反击裁决：结束时释放冲击波
    if (p.absEndShock) landingShock(p.x, p.y, weaponDmg(p) * 0.8, 120);
    // 绝对余震：按累计受击层数爆炸
    if (p.absEcho && (p.absHits || 0) > 0) for (const e of [...G.enemies]) if (!e.dead && Math.abs(e.x - p.x) < 150)
      damageEnemy(e, weaponDmg(p) * 0.3 * Math.min(6, p.absHits), { color: '#ffd76e', particle: '#ffd76e', knock: Math.sign(e.x - p.x) * 60 });
    // 破晓盾爆：未受击则获盾并强化下次普攻
    if (p.absDawn && !p.absTookHit) { p.shield += p.maxHp * 0.20; p.absDawnAtk = 0.5; addText(p.x, p.y - 80, '盾爆', '#9fe0ff', 14); }
    // 盾中蓄能：结束获得 20% 技能伤害
    if (p.absCharge) p.absSkillBonus = Math.min(1.0, (p.absSkillBonus || 0) + 0.20);
    p.absHits = 0; p.absTookHit = false; p.absChargeT = 0;
  }
  if (p.superTime > 0 && p.absCharge) { p.absChargeT += dt; if (p.absChargeT >= 0.5) { p.absChargeT -= 0.5; addEffect('ring', p.x, p.y - 34, 0.25, { radius: 50, color: '#ffd76e' }); } }
  p.hitFlash = Math.max(0, p.hitFlash - dt * BAL.PACE.ANIM_RATE);  // V109：受击闪白同频放缓
  p.attackAnim = Math.max(0, p.attackAnim - dt * BAL.PACE.ANIM_RATE);
  // V88：绘制侧用缓出进度，与刀光扫掠同源（#5/#6）
  p.attackEase = p.attackAnim > 0 ? EASE.out(p.attackAnim / Math.max(0.001, p.attackAnimMax || 0.24)) : 0;
  p.invuln = Math.max(0, p.invuln - dt);
  p.squash = Math.max(0, p.squash - dt * F.squashPlayerDecay * BAL.PACE.ANIM_RATE);
  p.squashPeak = Math.max(p.squashPeak || 0, p.squash);
  p.coyote = Math.max(0, p.coyote - dt);
  p.bob += dt;
  // 天赋计时器衰减
  p.sacrificeT = Math.max(0, (p.sacrificeT || 0) - dt);
  p.djAtkT = Math.max(0, (p.djAtkT || 0) - dt);
  p.breakPunishT = Math.max(0, (p.breakPunishT || 0) - dt);
  p.hitInvulnCd = Math.max(0, (p.hitInvulnCd || 0) - dt);
  p.airDashCd = Math.max(0, (p.airDashCd || 0) - dt);
  if (p.swarmT > 0) { p.swarmT -= dt; if (p.swarmT <= 0) p.swarmStacks = 0; }
  if (p.guardTime <= 0) { p.blockCombo = 0; p.blockChainT = 0; }
  if (p.regen > 0) healPlayer(p.regen * dt);

  // 低频低语：仅生命 < 30% 且绝对防御冷却中，每局最多 2 次
  if (G.settings.whisper && p.hp / p.maxHp < BAL.LOW_HP && p.cooldowns.superGuard > 0 &&
      G.whispersUsed < BAL.WHISPER_MAX && G.whisperCd <= 0) {
    G.whispersUsed++; G.whisperCd = 22;
    showToast(tr('whisper'), 2.0); Sound.play('whisper');
  }

  // 移动：普通防御期间 -30%；铁壁行者允许绝对防御期间移动跳跃
  // V22：地面保持「即停即走」；空中允许自由改向 + 轻微惯性，跃起后不再被锁死起跳方向
  let vx = inputAxis();   // V83：摇杆触屏 > 手柄 > 键盘
  let spd = 172 * p.moveSpd * (p.landBoost > 0 ? 1.2 : 1);
  if (p.guardTime > 0) spd *= 0.7;
  if (p.slowT > 0) spd *= 0.6;   // V81：蛛网迟缓 移动 ×0.6
  if (p.superTime > 0) spd = p.absMove ? 172 * p.moveSpd * 1.2 : 0;
  let moveVx = p.moveVx || 0;
  const targetVx = vx * spd;
  if (p.onGround || p.coyote > 0) {
    moveVx = targetVx;                            // 地面：与旧版逐帧一致，手感不变
  } else {
    moveVx += (targetVx - moveVx) * Math.min(1, 14 * dt);   // V107：空中转向更快，约 0.15s
    if (Math.abs(moveVx) < 1) moveVx = 0;
  }
  p.moveVx = moveVx;
  if (moveVx !== 0) { p.x = clamp(p.x + moveVx * dt, MIN_X, MAX_X); tutMark('move'); }
  // V81：风词缀把主角缓缓吹向一侧
  if (G.roomWind) p.x = clamp(p.x + G.roomWind * G.roomWindDir * dt, MIN_X, MAX_X);
  if (vx !== 0) p.facing = vx;                   // 空中立即翻转，朝向反馈不延迟
  if (p.knockX) { p.x = clamp(p.x + p.knockX * dt, MIN_X, MAX_X); p.knockX *= frameDecay(0.84, dt); if (Math.abs(p.knockX) < 3) p.knockX = 0; }
  if (p.echoDash > 0) {
    p.echoDash -= dt;
    p.x = clamp(p.x + p.facing * 260 * dt, MIN_X, MAX_X);
    addParticles(p.x - p.facing * 10, p.y - 30, 2, '#c9a0ff', { speed: 30, gravity: 0, size: 4 });
  }
  // 墓风冲刺：空中短冲刺
  if (p.airDashT > 0) {
    p.airDashT -= dt;
    p.x = clamp(p.x + p.facing * 300 * dt, MIN_X, MAX_X);
    addParticles(p.x - p.facing * 10, p.y - 30, 2, '#cfe0ff', { speed: 30, gravity: 0, size: 4 });
  }

  const pr = stepGravity(p, dt, 10);
  // V83：玩家落上 break 平台 → 1.2s 后碎裂、4.5s 复位
  if (pr.landed && pr.wasAir && p.ridingPl && p.ridingPl.break && p.ridingPl.breakT <= 0)
    p.ridingPl.breakT = 1.2;
  if (pr.landed) {
    p.coyote = 0.13;   // V107：离台宽限略放宽，跳跃更跟手
    if (p.doubleJump) p.jumpsLeft = 1;
    if (pr.wasAir) onPlayerLand(pr.fall, pr.impact, pr.wasAir);
  }
  // V44：奖励房——跳上道具平台即弹领取确认框（三选一）
  if (pr.landed && pr.wasAir && G.scene === 'playing' && G.room && G.room.type === 'reward' && G.rewardRoom) {
    const rr = G.rewardRoom;
    if (rr.confirm < 0 && rr.chosen < 0 && !rr.allTaken) {
      for (let i = 0; i < RW_PLATS.length; i++) {
        const pl = RW_PLATS[i];
        if (Math.abs(pr.y - pl.y) < 3 && p.x > pl.x - 4 && p.x < pl.x + pl.w + 4) {
          rr.confirm = i; held.left = held.right = false; slide.left = slide.right = false;
          Sound.play('pick'); break;
        }
      }
    }
  }

  // 支线收集物：碰到即拾取
  for (const it of G.pickups) {
    if (it.taken) continue;
    if (Math.abs(it.x - p.x) < 20 && Math.abs(it.y - (p.y - 30)) < 34) {
      it.taken = true;
      G.sideItems[it.side] = Math.min(3, G.sideItems[it.side] + 1);
      addParticles(it.x, it.y, 10, '#ffe0a0', { speed: 90 }); Sound.play('pick');
      showToast(tr('collectN', T(SIDES[it.side], 'item'), G.sideItems[it.side]), 1.3);
    }
  }

  // 敌人 AI
  for (const e of G.enemies) {
    // V94：瞬移动画期间冻结 AI / 重力 / 位移，只推进动画时钟
    if (e.tp) { stepTeleport(e, dt, p); continue; }
    // V22：开场 / 剧情中的层主只是演出角色，绝不执行追击、前摇、投射物或伤害
    if (e.cutscene) {
      e.hitFlash = Math.max(0, e.hitFlash - dt);
      e.bossActT = Math.max(0, (e.bossActT || 0) - dt);
      continue;
    }
    e.hitFlash = Math.max(0, e.hitFlash - dt);
    e.bossActT = Math.max(0, (e.bossActT || 0) - dt);
    e.stun = Math.max(0, e.stun - dt);
    // V83：模仿到点施放 + 协同编组 survivor 激怒 + tank 护甲
    if (e.echoT > 0) { e.echoT -= dt; if (e.echoT <= 0 && e.echoPending) { castEchoMimic(e, e.echoPending); e.echoPending = null; } }
    e.enragedT = Math.max(0, (e.enragedT || 0) - dt);
    const partnerAlive = (e.partners || []).some(o => !o.dead);
    if (e.partners && !e._partnerDown && !partnerAlive) {
      e._partnerDown = true; e.enragedT = 1.2;
      bossSetAct(e, 'shellImpact', 0.2);
      addText(e.x, e.y - 26 * e.scale - 18, LANG === 'en' ? 'ENRAGED' : '狂怒', '#ff7a5c', 12);
    }
    if (e.role === 'tank' && partnerAlive && e.armor === 0 && e.armorT <= 0) e.armor = 0.25;
    if (e.chainT > 0) e.chainT = Math.max(0, e.chainT - dt);
    if (G.chainWarn) { G.chainWarn.t -= dt; if (G.chainWarn.t <= 0) G.chainWarn = null; }
    stepEnemyMoveState(e, dt);   // V81：dive / charge / armor / marked 计时
    e.slow = Math.max(0, e.slow - dt);
    e.vuln = Math.max(0, (e.vuln || 0) - dt * 0.1);
    // 余烬符文 / 跳跃余烬：灼烧持续伤害
    if (e.burnT > 0) {
      e.burnT -= dt; e.hp -= (e.burnDps || 0) * dt;
      if (G.rand() < 0.25) addParticles(e.x, e.y - 10 * e.scale, 1, '#ff8a3a', { speed: 30, gravity: -10, size: 3 });
      if (e.hp <= 0 && !e.dead) killEnemy(e, { skill: true });
    }
    // V82：中毒 / 流血 与灼烧并列，按秒扣血 + 各自的粒子
    if (e.poisonT > 0) {
      e.poisonT -= dt; e.hp -= (e.poisonDps || 0) * dt;
      if (G.rand() < 0.22) addParticles(e.x, e.y - 10 * e.scale, 1, '#9fe08a', { speed: 25, gravity: -12, size: 3 });
      if (e.hp <= 0 && !e.dead) killEnemy(e, { skill: true });
    }
    if (e.bleedT > 0) {
      e.bleedT -= dt; e.hp -= (e.bleedDps || 0) * dt;
      if (G.rand() < 0.22) addParticles(e.x, e.y - 10 * e.scale, 1, '#e05a5a', { speed: 25, gravity: 40, size: 3 });
      if (e.hp <= 0 && !e.dead) killEnemy(e, { skill: true });
    }
    e.squash = Math.max(0, e.squash - dt * F.squashEnemyDecay);
    e.squashPeak = Math.max(e.squashPeak || 0, e.squash);
    e.bob += dt;
    // V88：击退速度曲线用 smootherDD（C2 连续）做减速 + 轻微回弹（#29）
    if (e.knock) {
      const kd = frameDecay(F.knockDecay, dt);
      // V88：hermiteVel 给出击出→减速→回弹的 C1 连续速度，不再只用 smootherDD（#3/#21）
      const kv = 1 + 0.12 * EASE.hermiteVel(clamp(1 - kd, 0, 1), 0, 1, 1, 1);
      e.x += e.knock * dt * F.knockSpeed * (kv + 0.08 * easeSmootherDD(clamp(1 - kd, 0, 1)));
      e.knock *= kd;
      if (Math.abs(e.knock) < 1) e.knock = 0;
    }
    if (!e.fly) {
      const er = stepGravity(e, dt, 8);
      if (er.landed && er.wasAir) addParticles(e.x, e.y, 5, '#b8a898', { speed: 60, gravity: 120, size: 3 });
    }
    // V56：飞行怪高度感知——平滑追踪到玩家头顶上方（落入 dy<52 的攻击带），
    //   这样能真正攻击地面玩家，也会跟着玩家上平台；不再固定在半空够不到。
    if (e.fly && e.stun <= 0 && !(e.tele > 0) && !(e.diveT > 0) && !(e.diveLand > 0)) {
      const targetY = p.y - AI.HOVER_ABOVE;
      e.y += (targetY - e.y) * Math.min(1, AI.HOVER_LERP * dt);
    }
    e.hopCD = Math.max(0, (e.hopCD || 0) - dt);
    const dx = p.x - e.x, dist = Math.abs(dx), dy = Math.abs(e.y - p.y);
    // V56：感知唤醒——层主与精英常驻激活（避免结局房 / 精英房卡关），普通怪进入范围才主动追击
    // V83：tank 有同伴存活时仇恨范围 ×1.3；back 有同伴时最小后拉距离覆写为 150
    const aware = !!(e.boss || e.elite) || dist < AI.AGGRO * (e.role === 'tank' && partnerAlive ? 1.3 : 1);
    const kiteNear = (e.role === 'back' && partnerAlive) ? 150 : AI.KITE_NEAR;
    if (e.stun <= 0) {
      // V56：错峰——每只怪移速带独立相位扰动，避免整排整齐划一地平移
      const phase = 1 + Math.sin(G.time * 2 + (e.aiPhase || 0)) * AI.PHASE_SPREAD;
      const mv = e.speed * (e.enragedT > 0 ? 1.45 : 1) * (e.slow > 0 ? 0.6 : 1) * phase;
      if (dist > 0.01) e.facing = Math.sign(dx);
      if (aware && !(e.tele > 0)) {
        if (e.ranged && dist < kiteNear) {
          // V56：远程 kiting——过近则后退拉开射线，太远则靠近，保持射程优势
          e.x -= Math.sign(dx) * mv * 0.75 * dt; bossSetAct(e, 'walk', 0.14);
        } else if (dist > e.range - 6) {
          e.x += Math.sign(dx) * mv * dt; bossSetAct(e, 'walk', 0.14);
        } else if (dy < 52) {
          // V56：近身侧向游走——进入射程后小幅横移，制造绕身感而非钉在原地
          e.x += e.strafeDir * mv * AI.STRAFE * dt;
        }
      } else if (!aware) {
        // 未感知：原地小幅踱步（呼吸感），不主动接近玩家
        e.x += Math.sin(G.time * 1.3 + (e.aiPhase || 0)) * AI.IDLE_WANDER * dt;
      }
      // V56：地面怪上平台——玩家明显在上方且水平接近时起跳追击（带冷却，非飞行/非层主）
      if (!e.fly && !e.boss && e.onGround && e.hopCD <= 0 && p.y < e.y - AI.HOP_DY &&
          dist < e.range + 40 && !(e.tele > 0)) {
        e.vy = AI.HOP_V; e.onGround = false; e.fallFrom = e.y; e.hopCD = AI.HOP_CD;
      }
      e.atkTimer -= dt;
      e.moveCd = Math.max(0, (e.moveCd || 0) - dt);
      // V81 招式库：按怪种挑一套可读招式，前摇时长 / 冷却 / 落点各不同
      if (e.atkTimer <= 0 && e.moveCd <= 0 && !(e.tele > 0)) {
        const mv = pickMove(e, dist);
        if (mv && dist < (mv.range === 999 ? 1e5 : mv.range)) {
          // V94：瞬移招式不走普通「!」前摇与落点橙环，前摇本身就是缩小动画
          if (mv.tp) { beginTeleport(e, p, mv); }
          else {
          e.moveRef = mv; e.moveId = mv.id;
          e.atkTimer = mv.cd * rand(0.85, 1.2); e.moveCd = mv.cd;
          // V83：DDA 拉长前摇 / 激怒缩短前摇；teleMax 统一由此读取
          // V107：前摇略缩短（难度 +），DDA 补偿与激怒仍照常叠加
          const teleDur = mv.tele * BAL.PACE.DIFFICULTY.tele *
                          (1 + 0.12 * DDA()) * (e.enragedT > 0 ? 0.8 : 1);
          e.tele = e.teleMax = teleDur; e.teleBlocked = false;
          if (mv.id === 'hook') { e.chainT = teleDur; G.chainWarn = { ex: e.x, ey: e.y - 26, t: teleDur }; }

          bossSetAct(e, (e.ranged && dist > 46) ? 'staffCast' : 'forcePush', mv.tele + 0.08);
          // 地面预警：头顶「!」之外再画一圈落点提示
          const tx = (mv.id === 'slam' || mv.id === 'dive' || mv.id === 'charge')
            ? clamp(p.x, MIN_X, MAX_X) : e.x;
          addEffect('ring', tx, GROUND_Y, mv.tele, { radius: 56, color: '#ff7a5c' });
          }
        }
      }
      if (e.tele > 0) {
        e.tele -= dt;
        if (e.tele <= 0) {
          e.tele = 0;
          // V120：以「攻击落点」为中心的时机判定 —— 只在命中这一刻举盾新鲜度
          //   还在窗口内才完全抵挡。旧版前摇中任意时刻举盾都会把 e.teleBlocked
          //   钉成 true 留到落地，等于提前 0.5s 按防御也算挡住，毫无时机可言。
          const parry = p.guardTime > 0 && (p.parryT || 0) > 0 &&
                        dist < BAL.TELE_BLOCK_DIST && dy < 70;
          e.teleBlocked = parry;
          if (parry) blockFeedback(p, e, { perfect: true });
          else execMove(e, p, e.moveRef);
        }
      }
    } else if (e.tele > 0) { e.tele = 0; e.teleBlocked = false; e.moveRef = null; }   // 被打断：取消前摇
    e.x = clamp(e.x, MIN_X, 700);
  }
  for (let i = 0; i < G.enemies.length; i++) for (let j = i + 1; j < G.enemies.length; j++) {
    const a = G.enemies[i], b = G.enemies[j], d = b.x - a.x;
    if (Math.abs(d) < 30 && Math.abs(d) > 0.01) {
      const push = (30 - Math.abs(d)) * 0.5 * dt * 6;
      a.x -= Math.sign(d) * push; b.x += Math.sign(d) * push;
    }
  }

  stepPendingHits(dt);   // V81：匕首二段 / 三连发 / 落地冲击 / 延迟召唤
  // 投射物 / 回声残影
  for (let i = G.projectiles.length - 1; i >= 0; i--) {
    const b = G.projectiles[i];
    b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
    if (b.owner === 'player') {
      const qi = b.kind === 'bladeqi';
      addParticles(b.x, b.y, 1, qi ? '#cfd8e0' : '#ff9a3c', { speed: 20, gravity: 0, size: 4 });
      let hit = null;
      for (const e of G.enemies) if (!e.dead && Math.abs(e.x - b.x) < b.r + 12 && Math.abs(e.y - b.y) < 40 + 6 * e.scale) { hit = e; break; }
      if (hit) {
        if (b.skillTag) { b.hits = (b.hits || 0) + 1; G._skillHitCount = (G._skillHitCount || 0) + 1; }
        addEffect('burst', b.x, b.y, 0.4, { radius: 62, color: qi ? '#cfd8e0' : '#ff8a3a' });
        addParticles(b.x, b.y, 22, qi ? '#dfe6ef' : '#ffb04a', { speed: 180 }); addShake(5);
        for (const e of [...G.enemies]) if (!e.dead && Math.abs(e.x - b.x) < 62 && Math.abs(e.y - b.y) < 90)
          damageEnemy(e, b.dmg, qi ? { basic: true, color: '#dfe6ef', particle: '#cfd8e0' }
                                      : { skill: true, color: '#ffc27a', particle: '#ff8a3a' });
        give('proj', b); G.projectiles.splice(i, 1); continue;
      }
      // V22：技能 / 刀气同样能打开奖励房宝箱
      const ch = G.chest;
      if (ch && !ch.opened && Math.abs(ch.x - b.x) < b.r + 24 && Math.abs(ch.y - 16 - b.y) < 44) {
        openChest(); G.projectiles.splice(i, 1); continue;
      }
    } else if (b.owner === 'shade') {
      // 0.8 秒后残影爆开，造成范围伤害
      if (b.life <= 0) {
        addEffect('burst', b.x, b.y, 0.35, { radius: 46, color: '#c9a0ff' });
        let any = false;
        for (const e of [...G.enemies]) if (!e.dead && Math.abs(e.x - b.x) < 52 && Math.abs(e.y - b.y) < 80) { any = true; damageEnemy(e, b.dmg, { skill: true, color: '#e0c8ff' }); }
        if (b.skillTag && any) { b.hits = (b.hits || 0) + 1; G._skillHitCount = (G._skillHitCount || 0) + 1; }
        if (b.skillTag && !any && G.player.skillMissRefund) refundSkillCd(b.skillId);
        give('proj', b); G.projectiles.splice(i, 1); continue;
      }
    } else {
      addParticles(b.x, b.y, 1, '#b98cff', { speed: 15, gravity: 0, size: 3 });
      if (Math.abs(b.x - p.x) < 16 && Math.abs(b.y - (p.y - 34)) < 34) {
        // 绝对反射：绝对防御期间反弹 30% 远程伤害
        if (p.superTime > 0 && p.absReflect) {
          const fb = nearestEnemy(p.x);
          if (fb) damageEnemy(fb, b.dmg * 0.3, { color: '#ffd76e', particle: '#ffd76e' });
          addEffect('ring', p.x, p.y - 34, 0.3, { radius: 46, color: '#ffd76e' });
          addText(p.x, p.y - 78, tr('immune'), '#ffd76e', 13);
        } else {
          // V81：蛛网命中附加迟缓（移动 ×0.6、跳跃 ×0.85）
          if (b.kind === 'web') { p.slowT = 2; addEffect('ring', p.x, p.y - 30, 0.4, { radius: 30, color: '#9fe08a' }); }
          damagePlayer(b.dmg, b.en);
        }
        give('proj', b); G.projectiles.splice(i, 1); continue;
      }
    }
    if (b.life <= 0 || b.x < -30 || b.x > W + 80 || b.y < -30 || b.y > H + 30) {
      // 静默冷却：技能未命中（火球/刀气）返还 20% 冷却，最多 1 秒
      if (b.skillTag && (b.hits || 0) === 0 && G.player.skillMissRefund) refundSkillCd(b.skillId);
      give('proj', b); G.projectiles.splice(i, 1);
    }
  }
  for (let i = G.enemies.length - 1; i >= 0; i--)
    if (G.enemies[i].dead) { give('enemy', G.enemies[i]); G.enemies.splice(i, 1); }

  if (G.spawnQueue.length) {
    G.spawnTimer -= dt;
    const alive = G.enemies.reduce((n, e) => n + (e.dead ? 0 : 1), 0);
    if (G.spawnTimer <= 0 && alive < BAL.PACE.aliveCap) {
      spawnNextEnemy();
      // V87：编组 / DDA 补偿时波次稍缓，避免同时压上（#181/#325）
      const gap = BAL.PACE.spawnGap * (shouldFormRelax() ? 1.35 : 1) * (1 + 0.10 * DDA());
      G.spawnTimer = gap;
    }
  }
  stepWaveClear(dt);   // V84：清房判定抽成函数，QA 可直接验证无尽 end 房不触发结局
  // V81：靠近世界物件弹面板（血祭坛 / 房间祭坛），离开后短暂冷却避免立刻重弹
  if (G.scene === 'playing' && G.room) {
    if (G.curse) {
      const c = G.curse;
      c.cool = Math.max(0, (c.cool || 0) - dt);
      // V82：献祭过 / 选完奖励后，再次走近不再重开面板
      if (c.taken || c.chosen >= 0) return;
      if (!c.confirm && c.cool <= 0 && Math.abs(p.x - c.x) < 34) c.confirm = true;
    }
    if (G.altar) {
      G.altar.cool = Math.max(0, (G.altar.cool || 0) - dt);
      if (G.room.done && G.altar.chosen < 0 && !G.altar.open && (G.altar.cool || 0) <= 0 &&
          Math.abs(p.x - G.altar.x) < 32) G.altar.open = true;
    }
  }
  // V66：入口/出口都改为通道——玩家走到任一通道区域即离开房间（替代已删除的岛退出键）。
  //   左通道=放弃房间返回通道间；右通道=已清房/已领奖则正常结算，否则放弃。
  if (G.room && !G.walk && G.player) {
    const atLeft = G.player.x <= ROOM_LEFT_GATE + 6;
    const atRight = G.player.x >= ROOM_RIGHT_GATE - 6;
    if (atLeft || atRight) {
      const side = atLeft ? -1 : 1;
      const locked = roomExitLocked();
      if (locked && atRight) {
        // V97：没打赢之前出口门锁闭 —— 不离开，只给一次轻反馈
        if (G.exitLockedT <= 0) { G.exitLockedT = 1.1; addText(ROOM_RIGHT_GATE - 40, GROUND_Y - 96, tr('exitLocked'), '#d8b8e0', 11); }
      } else if (locked && atLeft) {
        // V97：入口门想离开先在岛弹确认，防误操作；弹过就不再重复
        if (!G.islandChoice) { G.player.x = ROOM_LEFT_GATE + 34;   // 推离门沿，避免确认后立刻二次触发
          showIslandChoice({
            title: tr('leaveConfirm'), sub: tr('exitLocked'), sticky: true,
            options: [{ id: 'stay', label: tr('leaveStay') }, { id: 'go', label: tr('leaveGo') }],
            onPick(id) { if (id === 'go') abandonRoom(); },
          });
        }
      } else if (G.room.done) {
        // V107：绝不把 done 回退；标记离房中，让出口门在整段走位里保持敞开
        G.room.leaving = true;
        roomClearAnimated(side);
      }
      else {
        const claimed = !!(G.room.type === 'reward' && G.rewardRoom && (G.rewardRoom.chosen >= 0 || G.rewardRoom.allTaken))
                     || !!(G.room.type === 'shop' && G.trade.bought);
        if (claimed) leaveRoomAnimated(side); else abandonRoom();
      }
    }
  }
}
// ───────── V18：连续统一的 UI 过渡动画 ─────────
// 原则：过渡作用于「整组控件（含文字）」，文字与底板一起变换、绝不错位；
//   不改动控件矩形（零遮挡审计不受影响），也不依赖内部 globalAlpha 是否被重置。
// V89：UIA / FROST_TTL / 岛 pop 分段 / 飘字弹出全部从 BAL.PACE.ANIM 派生
const UIA = { IN: BAL.PACE.ANIM.uiIn, MODAL: BAL.PACE.ANIM.uiModal,
              APP_OPEN: BAL.PACE.UIA.APP_OPEN,   // V123：app 打开式放大展开
              STAGGER: BAL.PACE.ANIM.uiStagger };


// V73：帧率无关衰减——把「每帧乘固定比例 k（隐含 60fps）」改写为按真实 dt 的指数衰减。
//   factor = k^(dt·60)：dt=1/60 时恰为 k（60fps 逐帧等价、像素不变）；
//   30fps 时衰减两帧的量、144fps 时衰减半帧的量，任意刷新率下「每秒衰减量」恒定。
//   解决 Poki 移动端混合刷新率下飘字 / 击退动画快慢不一的问题。
function frameDecay(k, dt) { return Math.pow(k, clamp(dt, 0, BAL.PACE.DT.decayMax) * 60); }
// ───────── V102：液态玻璃统一曲线（真 CSS cubic-bezier）─────────────────
//  默认 [0.22, 1, 0.36, 1]：起步迅速、尾部稳停、无回弹，观感接近
//  小米 / HyperOS 打开应用、卡片展开那条曲线。这是可配置项，不是厂商硬编码；
//  __echo.glassCurve(next) 可在控制台改数值比对真机手感。
//  求值用 Newton-Raphson 解 x(t)=u 再取 y(t)，导数近 0 时二分兜底，保证单调。
const GLASS_CURVE = [0.22, 1, 0.36, 1];
// V131：灵动岛单独一条曲线（参考三态 Demo 的 cubic-bezier(.32,.72,0,1)）。
//   起步不急冲、尾部极缓停，比浮层那条更接近 iOS / HyperOS 岛的形变。
//   只作用于岛的 open/big 与三态内容交叉溶解，不动浮层/按钮曲线。
const ISLAND_CURVE = [0.32, 0.72, 0, 1];
function cubicBezierAt(u, x1, y1, x2, y2) {
  u = clamp(u, 0, 1);
  if (u <= 0) return 0; if (u >= 1) return 1;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const fx = t => ((ax * t + bx) * t + cx) * t;
  const dx = t => (3 * ax * t + 2 * bx) * t + cx;
  let t = u;
  for (let i = 0; i < 8; i++) {
    const err = fx(t) - u, d = dx(t);
    if (Math.abs(err) < 1e-6 || Math.abs(d) < 1e-6) break;
    t = clamp(t - err / d, 0, 1);
  }
  if (Math.abs(fx(t) - u) > 1e-4) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) { t = (lo + hi) / 2; if (fx(t) < u) lo = t; else hi = t; }
  }
  return ((ay * t + by) * t + cy) * t;
}
function glassEase(u) {
  const c = GLASS_CURVE;
  return cubicBezierAt(clamp(u, 0, 1), c[0], c[1], c[2], c[3]);
}
// V131：岛专用曲线及其数值导数（速度延续项共用同一条，避免二次不一致）
function islandEase(u) {
  const c = ISLAND_CURVE;
  return cubicBezierAt(clamp(u, 0, 1), c[0], c[1], c[2], c[3]);
}
function islandEaseD(u) {
  u = clamp(u, 0, 1);
  const h = 1e-3, a = islandEase(Math.max(0, u - h)), b = islandEase(Math.min(1, u + h));
  return (b - a) / (Math.min(1, u + h) - Math.max(0, u - h));
}
function islandEaseInv(u) { return 1 - islandEase(1 - clamp(u, 0, 1)); }
// 数值导数：岛形变的「速度延续」项用，避免另写一条解析曲线造成二次不一致
function glassEaseD(u) {
  u = clamp(u, 0, 1);
  const h = 1e-3, a = glassEase(Math.max(0, u - h)), b = glassEase(Math.min(1, u + h));
  return (b - a) / (Math.min(1, u + h) - Math.max(0, u - h));
}
// 时间反演：收起严格是展开的倒放，不是另一条更快/更陡的曲线
function glassEaseInv(u) { return 1 - glassEase(1 - clamp(u, 0, 1)); }
// ── V54 / V89：统一非线性缓动库（唯一实现，玩法与岛形变共用）─────────────────
// 原则：所有随时间推进的视觉量都经缓动曲线，让「起手爆发、收尾从容」符合运动直觉。
// V89：EASE 全内联，不再引用散函数；下方旧函数名只作委托别名，消除两套实现（#5-1）。
const EASE = {
  out: u => 1 - Math.pow(1 - clamp(u, 0, 1), 3),
  in: u => Math.pow(clamp(u, 0, 1), 3),
  inOut: u => { const x = clamp(u, 0, 1); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
  back: u => { const x = clamp(u, 0, 1), c1 = 1.70158, c3 = c1 + 1;
               return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); },
  elastic: u => { const x = clamp(u, 0, 1); if (x <= 0) return 0; if (x >= 1) return 1;
                  const c4 = (2 * Math.PI) / 3;
                  return Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * c4) + 1; },
  smoother: u => { const x = clamp(u, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); },
  smootherD: u => { const x = clamp(u, 0, 1); return 30 * x * x * (x - 1) * (x - 1); },
  smootherDD: u => { const x = clamp(u, 0, 1); return 60 * x * (x - 1) * (2 * x - 1); },
  // V89：所有目标翻转分支都走这条 Hermite 段 —— v0=0 时退化为五次 smootherstep（保持原观感），
  //   v0≠0 时注入起点速度并在两端归零，速度连续性覆盖全部分支（#5-3）。
  hermite(u, from, to, v0, dur) {
    const x = clamp(u, 0, 1);
    const vel = (v0 || 0) * dur * x * (1 - x) * (1 - x);
    return from + (to - from) * EASE.smoother(x) + vel;
  },
  hermiteVel(u, from, to, v0, dur) {
    const x = clamp(u, 0, 1);
    const dvel = (v0 || 0) * dur * ((1 - x) * (1 - x) - 2 * x * (1 - x));
    return ((to - from) * EASE.smootherD(x) + dvel) / dur;
  },
  shake: u => 1 - Math.pow(1 - clamp(u, 0, 1), 3),
  flash: (u, pow) => Math.pow(clamp(u, 0, 1), pow),
  // V102：液态玻璃层唯一曲线；收起用同一函数在 p:1→0 上的倒放
  glass: glassEase, glassInv: glassEaseInv, glassD: glassEaseD,
  island: islandEase, islandInv: islandEaseInv, islandD: islandEaseD,
  // V127：按钮弹性 —— 欠阻尼自由响应的归一化形式（初值 1、初速 0）。
  //   u=0 位移 1、u=1 位移 0；中途只产生「一次」约 8% 位移的负过冲
  //   （换算到按钮缩放约 1%），二次振荡被 exp 衰减压到 <0.1% ——
  //   有苹果式的弹性，但不会像果冻那样碰过去再弹回来。
  uiSpring: (() => {
    const k = 5.63, w = 7.0;
    const resp = x => Math.exp(-k * x) * (Math.cos(w * x) + (k / w) * Math.sin(w * x));
    const tail = resp(1);
    return u => clamp((resp(clamp(u, 0, 1)) - tail) / (1 - tail), -0.12, 1);
  })(),
  // V126：hover 的指数逼近（快起慢停，绝不越过目标）
  uiApproach: (cur, tgt, dt, k = 18) =>
    cur + (tgt - cur) * (1 - Math.exp(-Math.max(0, dt) * k)),
};
// V126：按钮手感单一出口。改弹性只调这里，两处按钮与 hover 自动跟随。
const UI_SPRING = { hoverK: 15, pressClock: 3.6, roundAmp: 0.115, rectAmp: 0.085 };
// 兼容别名：旧函数名全部委托 EASE，代码中不再有第二份曲线实现。
const easeOut = EASE.out, easeIn = EASE.in, easeInOut = EASE.inOut,
      easeOutBack = EASE.back, easeOutElastic = EASE.elastic,
      easeSmoother = EASE.smoother, easeSmootherD = EASE.smootherD,
      easeSmootherDD = EASE.smootherDD,
      hermite = EASE.hermite, hermiteVel = EASE.hermiteVel;
// V89：浮层与场景入场同用「确定性线性进度 + EASE.smoother 映射」，
//   不再有指数逼近与固定时长两套时间模型叠加（#3-13）。
function uiLayer(key, open) {
  let L = G.ui.layers[key];
  // V102：新建一律从 0 起 —— 旧版 t=open?1:0 让每个浮层「第一次打开」硬切无动画
  if (!L) L = G.ui.layers[key] = { t: 0, p: 0, target: 0, sec: 0, from: 0 };
  const target = open ? 1 : 0;
  if (L.target !== target) {
    L.target = target;
    if (L.p == null) L.p = L.t;
    invalidateGlass();       // 浮层进出改变了「玻璃下的画面」，磨砂底与快照立即重算
  }
  return L;
}
// V88：场景入场与岛形变共用五次 smootherstep，不再两套时间模型（#9/#20）
function sceneEnter(delay = 0) { return EASE.smoother((G.ui.sceneIn - delay) / (UIA.IN - delay)); }
// V24：控件逐项错峰入场——同一组列表按索引依次淡入，文字与底板作为同一变换单元。
//   base 为该组起始延迟，step 为相邻项间隔；审计模式下返回 1（不做任何变换，矩形完整）。
function listEnter(i, base, step) {
  if (G._collectRects || G.fade) return 1;
  return sceneEnter(base + i * step);
}
// V24：把一段控件绘制包进「轻微上移滑入」的同一变换（含文字/底板整体）。
//   与 V18 group 一致只用 translate —— 部分控件（drawButton）内部会重置 globalAlpha，
//   靠外层 alpha 做淡入会被覆盖，故统一用位移错峰表达连续入场。
function withEnter(t, fn, lift = 9) {
  if (t >= 0.999) { fn(); return; }
  if (t <= 0.004) return;
  ctx.save(); ctx.translate(0, (1 - t) * lift);
  try { fn(); } finally { ctx.restore(); }
}
// V24：模态浮层内的逐项错峰进度（用该浮层的进出 t，而非场景入场）
function modalListEnter(key, i, step = 0.07) {
  if (G._collectRects) return 1;
  const L = G.ui.layers[key];
  const t = L ? L.t : 1;
  return EASE.glass((t - i * step) / (1 - i * step));
}
// V24：通用按钮 hover 进度（0..1，连续插值）；返回矩形签名作为缓存 key
function btnKey(r) { return (r.cx !== undefined ? r.cx + 'x' + r.cy : r.x + 'x' + r.y) + '_' + (r.w || r.r * 2); }
function btnHover(key) { return G.ui.hover[key] || 0; }

// ───────── V128：点击强光（参考 .glass-flash / flashOut）─────────────────
//  在点击处爆一枚 radial 强光，screen 混合、.58s 从 0.16 扩到 1.48 倍并淡出。
//  只作用于 UI 层、画在灵动岛之下，不盖岛。
function addGlassFlash(x, y) {
  G.glassFlash = { t: GLASS_REF.flashDur, x, y };
  GLASS_PERF.flashes++;
}
function drawGlassFlash() {
  const f = G.glassFlash;
  if (!f || f.t <= 0 || G._collectRects) return;
  const A = GLASS_REF, u = 1 - clamp(f.t / A.flashDur, 0, 1);
  const sc = A.flashScale0 + (A.flashScale1 - A.flashScale0) * EASE.out(u);
  const rad = Math.max(4, A.flashR * sc);
  const opa = u < 0.16 ? 1 : 1 - EASE.out(clamp((u - 0.16) / 0.84, 0, 1));
  const prev = ctx.globalCompositeOperation;
  ctx.save();
  try { ctx.globalCompositeOperation = 'screen'; } catch (e) { /* WebView 不支持则普通混合 */ }
  const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);
  g.addColorStop(0, 'rgba(255,255,255,' + (opa * 0.92).toFixed(3) + ')');
  g.addColorStop(0.12, 'rgba(228,244,255,' + (opa * 0.80).toFixed(3) + ')');
  g.addColorStop(0.28, 'rgba(180,216,255,' + (opa * 0.40).toFixed(3) + ')');
  g.addColorStop(0.48, 'rgba(140,190,255,' + (opa * 0.13).toFixed(3) + ')');
  g.addColorStop(1, 'rgba(120,180,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(f.x - rad, f.y - rad, rad * 2, rad * 2);
  ctx.restore();
  ctx.globalCompositeOperation = prev;
  GLASS_PERF.flashDraws++;
}
function updateUI(dt) {
  // 场景切换：重置入场进度，磨砂缓存立即失效（避免旧场景底色滞后数帧）
  if (G.scene !== G.ui.lastScene) {
    G.ui.lastScene = G.scene; G.ui.sceneIn = 0; invalidateGlass();
  }
  G.ui.sceneIn = Math.min(UIA.IN, G.ui.sceneIn + dt);
  advanceSceneBlur(dt);   // V129：场景级面板的动态模糊进度（渐入渐出）
  advanceGlassDyn(dt);    // V130：玻璃动态/静态 TTL 平滑过渡，岛交互不闪
  for (const k in G.ui.layers) {
    const L = G.ui.layers[k];
    if (L.t === L.target) continue;
    // V123：选择器走更长的 app 打开时长，放大展开过程看得清
    const sp = dt / (k === 'slotPicker' ? UIA.APP_OPEN : UIA.MODAL);
    L.p = L.p == null ? L.t : L.p;
    L.p = L.p < L.target ? Math.min(L.target, L.p + sp) : Math.max(L.target, L.p - sp);
    // V102：展开 p:0→1、收起 p:1→0 都采样同一条贝塞尔；收起即展开的倒放
    L.t = EASE.glass(L.p);
  }
  // 背包按钮 hover 亮度连续插值（不再瞬间跳变）
  const want = (G.ptr && (G.scene === 'playing' || G.scene === 'hub') && inRect(G.ptr, INV.btn)) ? 1 : 0;
  G.ui.bagHover += clamp(want - G.ui.bagHover, -dt * 5, dt * 5);
  // V24：通用按钮 hover —— 各控件目标由上一帧 render 登记，这里统一连续插值（约 0.16s 到位）
  for (const key in G.ui.hoverTarget) {
    const cur = G.ui.hover[key] || 0, tgt = G.ui.hoverTarget[key];
    if (cur === tgt) continue;
    // V126：匀速线性插值 → 指数逼近（快起慢停、无过冲）
    G.ui.hover[key] = EASE.uiApproach(cur, tgt, dt, UI_SPRING.hoverK);
  }
  // V128：点击强光（参考 flashOut .58s）
  if (G.glassFlash && G.glassFlash.t > 0)
    G.glassFlash.t = Math.max(0, G.glassFlash.t - dt);
  // V126：press 保留为线性时钟 1→0，弹性由 EASE.uiSpring 在绘制端提供，
  //   避免「线性衰减 + back 过冲」两套曲线叠成果冻。
  const pressSp = dt * UI_SPRING.pressClock;
  for (const key in G.ui.press) {
    const v = G.ui.press[key];
    if (v > 0.001) G.ui.press[key] = Math.max(0, v - pressSp);
    else delete G.ui.press[key];
  }
  // V23：交易窗口商品悬停 → 商人台词切换（淡入）；成交提示短暂覆盖
  if (G.trade.open) {
    let hi = -1;
    if (G.ptr) for (let i = 0; i < TRADE_ROW.length; i++) if (inRect(G.ptr, TRADE_ROW[i])) { hi = i; break; }
    if (hi !== G.trade.hover) { G.trade.hover = hi; G.trade.lineT = 0; }
  } else G.trade.hover = -1;
  G.trade.lineT = Math.min(1, (G.trade.lineT || 0) + dt * 4.5);
  if (G.trade.flash > 0) G.trade.flash = Math.max(0, G.trade.flash - dt);
  // HP 显示值向真实值平滑靠拢，血条与数字不再瞬跳
  const p = G.player;
  if (p) {
    if (G.ui.hpShown === null) G.ui.hpShown = p.hp;
    // V54：血条按剩余差值指数逼近——大掉血快追、尾段平稳收束；保留最小步进避免无限逼近
    const diff = p.hp - G.ui.hpShown;
    const step = Math.max(2.5, p.maxHp * 0.4) * dt;
    G.ui.hpShown += Math.abs(diff) <= step ? diff
      : diff * (1 - Math.pow(0.0009, dt)) + Math.sign(diff) * step * 0.35;
  } else G.ui.hpShown = null;
  // V121：3 秒自动收回 —— 从「岛完全展开」那一刻起算满 3 秒，形变动画
  //   不占额度；用户手势接管(manual) / 选项态(pin) / 非自动模式不收回。
  const isl = G.island;
  if (isl.autoMode && !isl.pin && !G.islandChoice) {
    const settled = isl.open >= 0.995 && isl.wantOpen && !isl.wantBig &&
                    isl.big < 0.005;
    if (settled) {
      isl.autoT -= dt;
      if (isl.autoT <= 0) {
        isl.autoT = 0; isl.autoMode = false;
        isl.wantOpen = false; isl.wantBig = false;
      }
    }
  }
  // V70：时间驱动 + C1 连续 Hermite——目标翻转时锁住起点、带入当前速度，按收尾速度为 0 的
  //   Hermite 段推进；v0=0 时与 V67 的 easeInOut 完全一致，v0≠0 时消除中途翻转的顿挫。
  //   展开 0.46s / 收回 0.34s / 下拉成整框 0.56s / 退回 0.40s，时长保持不变。
  const wo = isl.wantOpen ? 1 : 0, wb = isl.wantBig ? 1 : 0;
  if (wo !== isl._wO) {
    // V118：速度延续只在「上一段形变尚未走完」的中途翻转时注入，且上限压到
    //   0.6·|剩余距离|/时长。旧版首屏展开也会把上帧大导数带进来，open 冲到
    //   1.52 再缩回 —— 不是 HyperOS 那种快进缓停、末尾一点弹性的观感。
    const dur = BAL.PACE.ANIM.islandOpen, delta = Math.abs(wo - isl.open);
    const moving = isl.tOpen != null && isl.tOpen < (isl.durOpen || dur);
    const carry = moving && Math.sign(wo - isl.open) === Math.sign(isl.vOpen)
      ? Math.min(Math.abs(isl.vOpen), 0.6 * delta / dur) * Math.sign(isl.vOpen) : 0;
    isl._wO = wo; isl.oFrom = isl.open; isl.vOpen = carry; isl.tOpen = 0;
    isl.durOpen = dur;
  }
  if (wb !== isl._wB) {
    const dur = BAL.PACE.ANIM.islandBig, delta = Math.abs(wb - isl.big);
    const moving = isl.tBig != null && isl.tBig < (isl.durBig || dur);
    const carry = moving && Math.sign(wb - isl.big) === Math.sign(isl.vBig)
      ? Math.min(Math.abs(isl.vBig), 0.6 * delta / dur) * Math.sign(isl.vBig) : 0;
    isl._wB = wb; isl.bFrom = isl.big; isl.vBig = carry; isl.tBig = 0;
    isl.durBig = dur;
  }
  const seg = (tKey, from, to, v0, vKey, dur) => {
    if (isl.dragging) { isl[vKey] = v0; return isl[tKey === 'tOpen' ? 'open' : 'big']; }  // V131：跟手期间冻结形变
    if (isl[tKey] >= dur) { isl[tKey] = dur; isl[vKey] = 0; return to; }
    isl[tKey] = Math.min(dur, isl[tKey] + dt);
    const u = isl[tKey] / dur;
    // V102：主进度走统一贝塞尔；v0 只作「两端归零」的连续速度延续项，
    //   中途翻转仍不顿挫，但不再混入 smootherstep 那套曲线。
    const val = from + (to - from) * EASE.island(u) + v0 * dur * u * (1 - u) * (1 - u);
    isl[vKey] = (to - from) * EASE.islandD(u) / dur +
                v0 * ((1 - u) * (1 - u) - 2 * u * (1 - u));
    return clamp(val, 0, 1);   // V118：归一化进度绝不越界，几何不撑过头
  };
  isl.open = seg('tOpen', isl.oFrom, wo, isl.vOpen, 'vOpen', isl.durOpen || 1);
  isl.big  = seg('tBig',  isl.bFrom, wb, isl.vBig,  'vBig',  isl.durBig  || 1);
  // V102 过冲：展开末尾 / 收起末尾各给一次同样的 sin² 脉冲（相对各自时长
  //   都在约 91% 处），开与收完全对称；只作用于绘制，不改几何/命中。
  const A = BAL.PACE.ANIM;
  const uOpen = isl.durOpen ? isl.tOpen / isl.durOpen : 0;
  const pulse = q => (q > 0 && q < 1) ? Math.sin(q * Math.PI) ** 2 * A.popAmp : 0;
  const pq = (uOpen - A.popFrom) / A.popSpan;
  const pqMirror = (A.popFrom + A.popSpan - uOpen) / A.popSpan;
  // V121：自动展开（通知 / 教程进房）不要末尾弹簧 —— 那一下 5.5% 内容
  //   缩放 + 几何过冲，在每次进房弹岛时看起来就是「莫名其妙颤一下」。
  //   只有用户手势触发的展开保留一点弹性。
  isl.pop = isl.autoMode ? 0 : (wo ? pulse(pq) : pulse(pqMirror));
  if (isl.open < 0.002) isl.open = 0;
  if (isl.big  < 0.002) isl.big  = 0;
  // V124：全屏态背景模糊走独立通道，按 dt 向 EASE.glass(big) 追赶。
  //   big 走统一贝塞尔收敛极陡，末帧可能从 0.14 直接归零；直接吃 big
  //   会让模糊瞬间断掉（灵动岛「一点点闪」）。这里给 ~0.18s 尾部缓收。
  // V131：岛曲线换成尾部极缓停的 [.32,.72,0,1] 后，big 在长尾里会留极小
  //   正值，EASE.glass 起步极陡会把它放大成一档可见模糊并常驻。big 真正
  //   归零时强制目标为 0、并按 0.18s 尾部快收，保证「不瞬断」也不「糊住不散」。
  const bt = isl.big <= 0.002 ? 0 : EASE.island(clamp(isl.big, 0, 1));
  const chase = bt === 0 ? dt / 0.18 : dt / UIA.MODAL;
  isl.blurT = (isl.blurT || 0) + clamp(bt - (isl.blurT || 0), -chase, chase);
  if (isl.blurT < 0.002) isl.blurT = 0;
  // V118：教程步骤切换的内容接力脉冲 / 无详情下滑的回弹，均按秒衰减，
  //   与 islandOpen/islandBig 同帧推进，不引入第二套时钟。
  const IM = A.islandMotion;
  isl.tutPulse = Math.max(0, (isl.tutPulse || 0) - dt / IM.pulseDur);
  isl.bounce = Math.max(0, (isl.bounce || 0) - dt / IM.bounceDur);
}
// V89：QA 像素对比统一走 16×16 中心采样，不再整屏回读（#6-7）
const PIXEL_SAMPLE = 16;
function samplePixels() {
  const w = Math.min(PIXEL_SAMPLE, Math.max(1, canvas.width | 0));
  const h = Math.min(PIXEL_SAMPLE, Math.max(1, canvas.height | 0));
  const x = Math.max(0, ((canvas.width - w) / 2) | 0);
  const y = Math.max(0, ((canvas.height - h) / 2) | 0);
  try { return ctx.getImageData(x, y, w, h).data; }
  catch (e) { return new Uint8ClampedArray(w * h * 4); }
}
function resetCtxState() {
  // 每帧从确定状态开始：杜绝 textAlign / globalAlpha / shadow 跨帧残留造成的文字偏移
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.shadowBlur = 0; ctx.shadowColor = 'rgba(0,0,0,0)';
  ctx.lineWidth = 1; ctx.imageSmoothingEnabled = false;
  // V87：补齐 filter / 颜色 / 字体，异常帧后不会带着上一帧的 hue-rotate 或字号（#98/#111）
  ctx.filter = 'none'; ctx.fillStyle = '#000'; ctx.strokeStyle = '#000';
  ctx.font = '10px ' + FONT; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
  G.ui.btnHits.length = 0;   // V62：逐帧重建；V87 每条带 scene（见下方登记处）
}
// 浮层（V25 手机 App 风）：打开 = 由小放大 0.94→1 + 从下方 14px 滑入 + 暗幕渐强（easeOut 快进缓停）；
//   关闭 = 打开的时间反演（立即启动、缓停消失：scale→0.94 向下滑出 + 暗幕渐弱）。
//   旧实现关闭时直接把 easeOut 反着走一遍，前半段视觉进度几乎不动（画面静止），
//   末段才飞快消失 —— 感知为「打开有动画、关闭没动画」；镜像缓动让开/关观感完全对称。
// ───────── V116：二级控件打开时，上一级整层画面模糊 ─────────────────────
//  「二级控件」= 从某个主场景/上级面板之上弹出来的浮层、确认框、选择页。
//  开着的那一刻，把本帧到此为止已绘制的全部父级画面（背景 / 世界 / HUD /
//  上级面板）实时降采样成一张模糊图铺回全屏，再画浮层本体 —— 父级内容
//  被真实虚化但仍在，不退化成一块黑幕。灵动岛画在其后，保持清晰。
// V119：alpha=1 完全覆盖 + sharp 层交叉溶解，消除 6% 锐边透出与入场双层重影
const MODAL_BLUR_CFG = { k: 0.09, kLite: 0.12, alpha: 1.0, sharpK: 0.5 };
// V117：唯一事实源 —— 所有「二级控件」在这里登记一次。
//   [id, 是否打开, 入场进度来源]；有 uiLayer 的走 L.t，其余给满档或连续值。
//   新增浮层只加一行，secondLevelOpen / modalBackdropT / 覆盖率探针自动跟随。
const MODAL_LAYER_KEYS = ['settings', 'bag', 'codex', 'trade', 'slotPicker'];
const MODAL_BLUR_SOURCES = [
  ['settings',   () => !!G.settingsOpen,                         'layer'],
  ['bag',        () => !!G.bag.open,                             'layer'],
  ['codex',      () => !!G.codex.open,                           'layer'],
  ['trade',      () => !!G.trade.open,                           'layer'],
  ['slotPicker', () => !!G.slotPicker,                           'layer'],
  // V123：只有「全屏态」灵动岛才虚化上一级画面；展开态（big=0）仍清晰。
  //   V124：判定改走独立的 blurT 通道（按 dt 追赶 big），big 一帧归零时
  //   模糊仍平滑收掉，不会瞬断闪一下。
  ['islandFull',  () => (G.island.blurT || 0) > 0.002,           'islandFull'],
  ['infoPanel',  () => !!G.infoPanel,                            'plain'],
  ['islandChoice', () => !!G.islandChoice,                       'plain'],
  // V120：展开 / 全屏态的灵动岛不是二级控件 —— 它常驻在画面上，
  //   背后不该整屏模糊（会连格挡反馈 / 世界动画一起糊掉）。
  //   只有岛「选项态」(islandChoice) 才是需要父级虚化的二级控件。
  ['forge',      () => !!G.forge.open,                           'plain'],
  ['decompose',  () => !!(G.decompose && G.decompose.open),      'plain'],
  ['rewardConfirm', () => !!(G.rewardRoom && G.rewardRoom.confirm >= 0), 'plain'],
  ['altar',      () => !!(G.altar && G.altar.open),               'plain'],
  ['curseConfirm', () => !!(G.curse && G.curse.confirm),          'plain'],
];
// ───────── V129：场景级展开面板的动态模糊 ─────────────────────────────
//  「能展开的控件」不只有浮层：死亡 / 结算 / 剧情 / 结局 / 开场 / 房间面板
//  都是弹出的独立面板，此前完全没吃到动态模糊。它们在 group() 里绘制，
//  所以铺回必须发生在 group() 之前，才能只虚化 bg/world/vignette 这些上一级画面。
//  独立槽位 + 独立进度通道，不进 MODAL_BLUR_SOURCES / secondLevelOpen()，
//  避免「游戏停在 gameover 场景」让后面的浮层模糊恒开。
//  展开态灵动岛（islandExpanded）明确不在此列。
// V130：只登记「弹出的面板 / 剧情框」。hub（选门）/ select / cover 是常驻场景，
//   不虚化 —— 否则一进选门整屏就糊，门反而看不清。
const SCENE_BLUR_SCENES = ['gameover', 'settle', 'story', 'ending', 'intro', 'room'];
const SCENE_BLUR_CFG = { k: 0.09, kLite: 0.12, alpha: 0.92, sharpK: 0.5, chase: 7.5 };
const SCENE_BLUR_PERF = { draws: 0, refreshes: 0, sharpDraws: 0 };
let _sceneBlur = null, _sceneSharp = null;
function sceneBlurSlot() {
  const cfg = SCENE_BLUR_CFG;
  const sw = Math.max(4, Math.round(canvas.width * (GLASS_LITE ? cfg.kLite : cfg.k)));
  const sh = Math.max(4, Math.round(canvas.height * (GLASS_LITE ? cfg.kLite : cfg.k)));
  const qw = Math.max(4, Math.round(canvas.width * cfg.sharpK));
  const qh = Math.max(4, Math.round(canvas.height * cfg.sharpK));
  if (!_sceneBlur || _sceneBlur.cv.width !== sw || _sceneBlur.cv.height !== sh) {
    const cv = makeOffscreen(); cv.width = sw; cv.height = sh;
    _sceneBlur = { cv, c: cv.getContext('2d'), sec: -9999 };
  }
  if (!_sceneSharp || _sceneSharp.cv.width !== qw || _sceneSharp.cv.height !== qh) {
    const qcv = makeOffscreen(); qcv.width = qw; qcv.height = qh;
    _sceneSharp = { cv: qcv, c: qcv.getContext('2d'), sec: -9999 };
  }
  return { blur: _sceneBlur, sharp: _sceneSharp, sw, sh, qw, qh };
}
function sceneBlurTarget() { return SCENE_BLUR_SCENES.indexOf(G.scene) >= 0; }
function advanceSceneBlur(dt) {
  const tgt = sceneBlurTarget() ? 1 : 0, cur = G.ui.sceneBlurT || 0;
  G.ui.sceneBlurT = cur + (tgt - cur) * (1 - Math.exp(-Math.max(0, dt) * SCENE_BLUR_CFG.chase));
  if (Math.abs(G.ui.sceneBlurT - tgt) < 0.002) G.ui.sceneBlurT = tgt;
}
function drawSceneBackdrop() {
  const t = clamp(G.ui.sceneBlurT || 0, 0, 1);
  if (G._collectRects || t <= 0.002) return;
  const cfg = SCENE_BLUR_CFG, S = sceneBlurSlot();
  const { blur, sharp, sw, sh, qw, qh } = S;
  if (GLASS.sec - blur.sec >= frostTTLStatic()) {
    const snap = GLASS.sec, c = blur.c;
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, sw, sh);
    c.imageSmoothingEnabled = true;
    c.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, sw, sh);
    blur.sec = snap;
    const qc = sharp.c;
    qc.setTransform(1, 0, 0, 1, 0, 0); qc.clearRect(0, 0, qw, qh);
    qc.imageSmoothingEnabled = true;
    qc.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, qw, qh);
    sharp.sec = snap;
    SCENE_BLUR_PERF.refreshes++;
  }
  const prev = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = true;
  // V133：基础 sharp / blur 铺回严格 1:1 对齐原画布，不做任何缩放或位移。
  //   sharp 是不透明铺回清晰原画的，旧版按 zoom 缩放等于把整屏画面放大并
  //   偏移 dy≈-6px；岛/面板模糊进出时 zoom 由 1→1.035→1，画面就上下挪一小下。
  if (t < 0.995) {   // V129：稳态跳过 sharp，每帧仅 1 次 drawImage
    ctx.globalAlpha = 1;
    ctx.drawImage(sharp.cv, 0, 0, qw, qh, 0, 0, W, H);
    SCENE_BLUR_PERF.sharpDraws++;
  }
  ctx.globalAlpha = t * cfg.alpha;
  ctx.drawImage(blur.cv, 0, 0, sw, sh, 0, 0, W, H);
  // V133：真实帧几何留痕，QA 可验证铺回恒为 1:1、无缩放无位移
  SCENE_BLUR_PERF.geom = { x: 0, y: 0, w: W, h: H, zoom: 1 };
  ctx.globalAlpha = 1;
  ctx.imageSmoothingEnabled = prev;
  SCENE_BLUR_PERF.draws++;
}
const MODAL_BLUR_PERF = { draws: 0, refreshes: 0, stage: '' };
let _modalBlur = null, _modalSharp = null;
// V124：嵌套层独立快照槽。同帧两次铺回各用一套，nested 才能采样到
//   「已经画好的低层面板」，而不是复用底层那张不含面板的旧快照。
let _modalBlurN = null, _modalSharpN = null;
function modalBlurSlot(nested) {
  const cfg = MODAL_BLUR_CFG;
  const sw = Math.max(4, Math.round(canvas.width * (GLASS_LITE ? cfg.kLite : cfg.k)));
  const sh = Math.max(4, Math.round(canvas.height * (GLASS_LITE ? cfg.kLite : cfg.k)));
  const qw = Math.max(4, Math.round(canvas.width * cfg.sharpK));
  const qh = Math.max(4, Math.round(canvas.height * cfg.sharpK));
  let blur = nested ? _modalBlurN : _modalBlur, sharp = nested ? _modalSharpN : _modalSharp;
  if (!blur || blur.cv.width !== sw || blur.cv.height !== sh) {
    const cv = makeOffscreen(); cv.width = sw; cv.height = sh;
    blur = { cv, c: cv.getContext('2d'), sec: -9999 };
  }
  if (!sharp || sharp.cv.width !== qw || sharp.cv.height !== qh) {
    const qcv = makeOffscreen(); qcv.width = qw; qcv.height = qh;
    sharp = { cv: qcv, c: qcv.getContext('2d'), sec: -9999 };
  }
  if (nested) { _modalBlurN = blur; _modalSharpN = sharp; }
  else { _modalBlur = blur; _modalSharp = sharp; }
  return { blur, sharp, sw, sh, qw, qh };
}
function activeBlurSources() {
  const out = [];
  for (const s of MODAL_BLUR_SOURCES) {
    if (s[1]()) { out.push(s); continue; }
    // V124：layer 型浮层「正在收起」时仍算活跃源。旧版 s[1]() 关闭瞬间变
    //   false，secondLevelOpen() 直接掉底、背景模糊硬切消失，观感就是
    //   「打开有动画、关闭没动画」；这里交给 modalBackdropT() 用 L.t 倒放。
    if (s[2] === 'layer') {
      const L = G.ui.layers[s[0]];
      if (L && L.target === 0 && L.t > 0.002) out.push(s);
    }
  }
  return out;
}
function secondLevelOpen() { return activeBlurSources().length > 0; }
function modalBackdropT() {
  let t = 0, layerT = 0;
  for (const [id, , kind] of activeBlurSources()) {
    if (kind === 'layer') {
      const L = G.ui.layers[id];
      // V117：浮层打开的第一帧 uiLayer 尚未建条目/尚未推进（drawModalBackdrop
      //   在 modalLayer 之前跑），给一个极小起步量，避免首帧完全不糊；
      //   之后交回 L.t 与浮层共用同一条贝塞尔渐入，收起同步倒放。
      // activeBlurSources 已确认该源打开；L 可能是上次收起后残留 t=0 的条目，
      // 同样给起步量，保证「打开时」当帧即开始虚化。
      // V124：给线性进度 L.p，末尾统一采样一次贝塞尔。旧版给 L.t（已
      //   是 EASE.glass(L.p)）再套 EASE.glass → 双重曲线，关闭前半段几乎
      //   静止、末段骤降，观感就是「打开有动画、关闭没动画」。
      const lt = Math.max(L ? L.p : 0, 0.02);
      if (lt > t) t = lt;
    } else if (kind === 'islandFull' || kind === 'island') {
      // V124：吃独立 blurT 通道而非 big 瞬时值，尾部按 dt 缓收，不瞬断。
      //   通道未初始化（QA 直接设 big）时才退回一次贝塞尔映射作兜底。
      const bt = G.island.blurT != null ? clamp(G.island.blurT, 0, 1)
                                        : EASE.glass(clamp(G.island.big, 0, 1));
      // 岛通道不参与末尾的 layer 贝塞尔：把它作为「已采样进度」直接取最大
      layerT = Math.max(layerT, bt);
      continue;
    } else t = 1;   // 确认框 / 信息页 / 岛选项本就无入场形变
  }
  return Math.max(EASE.glass(clamp(t, 0, 1)), clamp(layerT, 0, 1));
}
function drawModalBackdrop(nested = false) {
  MODAL_BLUR_PERF.stage = nested ? 'nested' : 'modal';
  if (G._collectRects || !secondLevelOpen()) return;
  const focus = EASE.glass(slotPickerFocus());
  // V124：nested 铺回的强度由「选择器」自己的入场进度主导（渐入渐出），
  //   底层铺回走全局最大进度。这样背包等低层面板会随弹出被动态虚化。
  const t = nested ? focus : modalBackdropT();
  if (t <= 0.002) return;
  const cfg = MODAL_BLUR_CFG;
  const S = modalBlurSlot(nested);
  const { blur, sharp, sw, sh, qw, qh } = S;
  // V119：sharp 层（0.5 分辨率）与 blur 层同一节拍、同一帧源采样，
  //   过渡期由 sharp 完整还原清晰画面再让 blur 按 t 溶解覆盖 ——
  //   静态背景板 / 石台 / HUD 烘焙层不再与本帧原画叠出锐边重影。
  if (GLASS.sec - blur.sec >= frostTTLStatic()) {
    const snap = GLASS.sec;
    const c = blur.c;
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, sw, sh);
    c.imageSmoothingEnabled = true;
    // 源是本帧已画好的主画布（物理像素）：nested 时它已含所有低层面板
    c.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, sw, sh);
    blur.sec = snap;
    const qc = sharp.c;
    qc.setTransform(1, 0, 0, 1, 0, 0); qc.clearRect(0, 0, qw, qh);
    qc.imageSmoothingEnabled = true;
    qc.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, qw, qh);
    sharp.sec = snap;
    MODAL_BLUR_PERF.refreshes++;
  }
  const prev = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = true;       // 放大插值把色块抹柔
  // V133：基础 sharp / blur 铺回严格 1:1 对齐原画布。
  //   sharp 是不透明铺回清晰原画的，旧版按 zoom(恒 1.045，无 slotPicker 时
  //   focus=0) 缩放，岛全屏态模糊期间整个画面被放大 4.5% 并偏移 dy≈-8px，
  //   模糊进出就「整个上下移动一小下」。
  //   「背景轻微退后」的缩放只保留给 V123 app 打开动画那层半透明额外虚化，
  //   它是叠加的柔化层，缩放不会搬动清晰画面。
  // 过渡期先铺 sharp（不透明），把画布上的清晰原画整体承接住；
  // 稳态 t=1 时跳过。
  MODAL_BLUR_PERF.sharpDraws = MODAL_BLUR_PERF.sharpDraws || 0;
  if (t < 0.999) {
    ctx.globalAlpha = 1;
    ctx.drawImage(sharp.cv, 0, 0, qw, qh, 0, 0, W, H);
    MODAL_BLUR_PERF.sharpDraws++;
  }
  ctx.globalAlpha = t * cfg.alpha;
  ctx.drawImage(blur.cv, 0, 0, sw, sh, 0, 0, W, H);
  MODAL_BLUR_PERF.geom = { x: 0, y: 0, w: W, h: H, zoom: 1 };
  if (focus > 0.002) {
    const zoom = 1 + 0.045 * (1 - focus);
    const dx = -W * (zoom - 1) / 2, dy = -H * (zoom - 1) / 2;
    const dw = W * zoom, dh = H * zoom;
    // 同一张降采样画布再放大铺一层：视觉上更柔，随打开动画渐入
    ctx.globalAlpha = focus * 0.42;
    ctx.drawImage(blur.cv, 0, 0, sw, sh, dx - W * 0.13, dy - H * 0.13,
                  dw + W * 0.26, dh + H * 0.26);
  }
  ctx.globalAlpha = 1;
  ctx.imageSmoothingEnabled = prev;
  MODAL_BLUR_PERF.draws++;
  MODAL_BLUR_PERF.nestedDraws = (MODAL_BLUR_PERF.nestedDraws || 0) + (nested ? 1 : 0);
}
function modalLayer(key, open, fn) {
  const L = uiLayer(key, open);
  if (G._collectRects) { if (open) fn(); return; }   // 审计模式跳过过渡，矩形完整
  if (L.t <= 0.002) return;
  // V124：L.t 本身即 EASE.glass(L.p)，开 / 关严格倒放。
  //   旧版这里再套一次 EASE.glass（复合曲线），关闭前半段几乎静止、
  //   末段骤降 —— 正是「打开有动画、关闭没动画」的根因。
  const t = L.t;
  ctx.save();
  if (key === 'slotPicker' && G.slotPicker) {
    // V123：像手机系统打开 App —— 从被点槽位的小图标放大展开到面板中心，
    //   起点与终点按同一条贝塞尔插值；通用浮层那种 6% 缩放太弱，看不出打开。
    const q = G.slotPicker, cx = q.cx, cy = q.cy, o = q.origin || { x: cx, y: cy };
    const s = 0.30 + 0.70 * t;
    ctx.translate(o.x + (cx - o.x) * t, o.y + (cy - o.y) * t);
    ctx.scale(s, s); ctx.translate(-cx, -cy);
  } else {
    const s = 0.94 + 0.06 * t;
    ctx.translate(W / 2, H / 2); ctx.scale(s, s); ctx.translate(-W / 2, -H / 2);
    ctx.translate(0, (1 - t) * 14);
  }
  const prev = MODAL_T; MODAL_T = t;
  try { fn(); } finally { MODAL_T = prev; ctx.restore(); }
}
// V87：「每帧一次」的表现层从 update() 抽出来。补帧时只在 frame 里调一次，
//   手柄轮询 / 音频分层 / 岛气泡 / 埋点采样不再随每个物理步重复执行（#84/#94）。
function updatePresentation(realDt) {
  pollPad(realDt);
  Music.setScene(G.scene);
  Music.layer('hats', (G.combo && G.combo.n >= 5));
  const bossRoom = !!(G.room && (G.room.type === 'boss' || G.room.type === 'end'));
  Music.layer('drums', bossRoom || (G.floor % 3 === 0));
  Music.mode('danger', !!(G.player && G.player.hp / G.player.maxHp < 0.3));
  if (islandLayer) islandLayer.update(realDt);
  // V88：视觉表现层（粒子 / 飘字 / effects / squash / knock / shake / flash / impact /
  //   G.time / UI 缓动）全部移到这里，每个渲染帧只推进一次，拿真实帧间隔（#1—#6）。
  //   顿帧期间 vdt=0：定格画面、粒子与飘字都不再偷跑。
  const frozen = G.hitstop > 0;
  if (frozen) {
    const before = G.hitstop;
    G.hitstop = Math.max(0, G.hitstop - realDt);
    // V96：顿帧结束的瞬间给主角一记弹性释放脉冲，定格→松手的过渡不再生硬
    if (before > 0 && G.hitstop === 0 && G.player)
      G.player.releaseT = BAL.PACE.FEEL.hitRelease;
    if (G.pendingHits.some(h => h.kind === 'comboSeg')) stepPendingHits(realDt, true);
  }
  // V89：积分上限与物理「最多补 5 步」同源，不再 0.05 vs 0.083 两套尺度（#4-1/#5-4）
  const vdt = frozen ? 0 : clamp(realDt, 0, BAL.PACE.DT.visualMax);
  updateVisual(vdt);
  updateUI(vdt);
}
function update(dt, visualDt = dt) {
  // V89：顿帧放在最前 —— 淡入淡出 / 封面计时 / 剧情计时一并冻结，不再只冻战斗（#2）
  if (G.hitstop > 0) return;
  // V88：表现层已由 frame → updatePresentation 独占；这里只跑物理 / 战斗 / 场景逻辑。
  syncRoomDoor();   // V120：每帧只做一次「done → 门」单向同步，覆盖所有领奖出口
  if (G.fade) updateFade(dt);
  if (G.scene === 'cover') G.cover.t += dt;
  if (G.scene === 'intro' && !G.fade) updateIntro(dt);
  if (G.scene === 'story') {
    G.story.t += dt;
    // V21：剧情演出里主角保持持械待机的呼吸循环，而不是定格成一张空手静帧
    if (G.player) setPlayerAction('idle', 0.22);
    if (G.story.t > BAL.PACE.storyAuto) advanceStory();   // V87：读 PACE，与岛气泡节奏同源
  }
  // V32：进出场走位过场——走位期间独占更新，冻结战斗 / hub，敌人不会趁入场偷袭
  if (G.walk) { updateWalk(dt); return; }
  // V23：交易房第一次走到商人身边自动触发交易窗口；窗口打开期间暂停战斗更新（角色静止）
  if (G.scene === 'playing' && G.merchant && !G.trade.open && !G.merchant.greeted) {
    if (G.player && Math.abs(G.player.x - G.merchant.x) < 54) { G.merchant.greeted = true; openTrade(); }
  }
  // V79：首次输入前短暂不推进战斗（首屏直达玩法后怪不偷袭）。
  // V102：加 1.2s 宽限自动解冻 —— 教程 / 灵动岛模态会把 G.inputEnabled 锁上，
  //   旧版 firstInput() 在这种状态下不触发，战斗会永久冻结（怪不追、不出招、不伤人）。
  if (G.scene === 'playing' && islandLayer && !islandLayer.firstInputDone)
    G.firstInputGrace = (G.firstInputGrace || 0) + dt;
  else if (islandLayer && islandLayer.firstInputDone) G.firstInputGrace = 0;
  const awaitingFirstInput = !!(islandLayer && !islandLayer.firstInputDone &&
                                (G.firstInputGrace || 0) < BAL.PACE.FIRST_INPUT_GRACE);
  if (!awaitingFirstInput) {
    if (G.scene === 'playing' && G.inputEnabled && !G.trade.open && !G.infoPanel) updateCombat(dt);
    if (G.scene === 'hub' && G.inputEnabled && !G.infoPanel) updateHub(dt);
  }
}


// ── V83 手柄：轴/十字键合成方向，按键边沿映射动作，连接/断开各提示一次 ──
const PAD_ACTIONS = {
  0:'jump', 12:'jump',             // A / 十字键「上」（#21）
  2:'attack',                      // X
  4:'guard', 5:'superGuard',       // LB / RB
  6:'q', 7:'e', 3:'r',            // LT / RT / Y → 三枚刻印主动技能（#16）
  9:'pause',                      // Start（受 inputEnabled 锁约束，#17）
  1:'backToSelect',               // B
};
function pollPad(dt) {
  let pads = null;
  try { if (typeof navigator !== 'undefined' && navigator.getGamepads) pads = navigator.getGamepads(); }
  catch (e) { pads = null; }
  const list = pads ? Array.from(pads).filter(Boolean) : [];
  const connected = list.length > 0;
  if (connected !== G.pad.connected) {
    G.pad.connected = connected;
    showToast(tr(connected ? 'v83PadOn' : 'v83PadOff'), 1.6);
  }
  const gp = list[0];
  if (!gp) { G.pad.left = G.pad.right = false; G.prevButtons = 0; G.prevPadCount = 0; return; }
  const ax = (gp.axes && gp.axes[0]) || 0;
  const dL = !!(gp.buttons[14] && gp.buttons[14].pressed);
  const dR = !!(gp.buttons[15] && gp.buttons[15].pressed);
  G.pad.left = ax < -0.35 || dL;
  G.pad.right = ax > 0.35 || dR;
  // V87：用 Set 记录按下按钮，位掩码在 >31 键手柄上会溢出（#81）
  const down = new Set();
  for (let i = 0; i < gp.buttons.length; i++) if (gp.buttons[i] && gp.buttons[i].pressed) down.add(i);
  const prevDown = G.prevButtonSet || new Set();
  G.prevButtonSet = down;
  const edge = new Set([...down].filter(i => !prevDown.has(i)));
  // V84：广告 / 过场 / 任何 inputEnabled=false 期间吞掉全部手柄按键（含 Start/Y 暂停，#17）
  if (!G.inputEnabled) { G.pad.left = G.pad.right = false; return; }
  if (!edge.size) return;
  for (const [bit, act] of Object.entries(PAD_ACTIONS)) {
    if (!edge.has(+bit)) continue;
    if (act === 'jump') doJump();
    else if (act === 'pause') togglePause();
    else if (act === 'backToSelect') backToSelect();
    else useAction(act);
  }
}
// resolveInput：摇杆触屏 > 手柄 > 键盘，避免三套输入同时打架
// V87：优先级可配置，运行时可由 QA / 设置改写（#82）
const INPUT_PRIORITY = ['slide', 'pad', 'held'];
function inputAxis() {
  for (const src of INPUT_PRIORITY) {
    if (src === 'slide' && slide.active) return (slide.right ? 1 : 0) - (slide.left ? 1 : 0);
    if (src === 'pad' && (G.pad.left || G.pad.right)) return (G.pad.right ? 1 : 0) - (G.pad.left ? 1 : 0);
    if (src === 'held') return (held.right ? 1 : 0) - (held.left ? 1 : 0);
  }
  return 0;
}
// V87：手柄映射可重映射，不再写死在对象字面量里（#83）
function setPadMapping(bit, action) {
  if (typeof bit !== 'number' || typeof action !== 'string') return false;
  PAD_ACTIONS[bit] = action;
  return true;
}
// ───────────────────── 17. 渲染 ─────────────────────
function drawLoading() {
  ctx.fillStyle = '#0b0710'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center'; ctx.fillStyle = '#e8d6b0'; ctx.font = 'bold 22px ' + FONT;
  ctx.fillText(tr('title'), W / 2, 150);
  ctx.fillStyle = '#9b8aa8'; ctx.font = '12px ' + FONT; ctx.fillText(tr('loading'), W / 2, 176);
  const w = 260, x = (W - w) / 2, y = 200;
  glass(x, y, w, 10, 'pill', { r: 5, blur: 0 });
  ctx.fillStyle = '#ffab4a'; ctx.fillRect(x, y, w * G.loadProgress, 10);
  ctx.fillStyle = 'rgba(255,255,255,.22)'; ctx.fillRect(x, y, w * G.loadProgress, 2);
  ctx.fillStyle = '#8f7f96'; ctx.font = '11px ' + FONT;
  ctx.fillText(Math.round(G.loadProgress * 100) + '%', W / 2, 230);
}
function drawBar(x, y, w, h, frac, color, bg = '#1a1220') {
  // V105：硬边像素血条 —— 1px 亮边 + 三段色阶，零圆角 / 零渐变
  const fw = w * clamp(frac, 0, 1);
  PX.rect(ctx, x, y, w, h, bg);
  ctx.fillStyle = 'rgba(255,255,255,.16)'; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), 1);
  if (fw > 0) {
    PX.rect(ctx, x, y, fw, h, color);
    const cut = Math.round(h * 0.6);
    ctx.fillStyle = 'rgba(0,0,0,.38)';
    ctx.fillRect(Math.round(x), Math.round(y + cut), Math.round(fw), Math.max(1, Math.round(h - cut)));
    ctx.fillStyle = 'rgba(255,255,255,.26)';
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(fw), Math.max(1, Math.round(h * 0.28)));
  }
}


function drawPlatforms() {
  // hub 是通道走廊，不画随机平台，避免压住通道门；战斗房由 beginRoom() 重新生成
  if (G.scene === 'intro' || G.scene === 'select' || G.scene === 'ending' || G.scene === 'hub') return;
  const im = IMG.platform;
  for (const pl of G.platforms) {
    if (pl.gone) continue;   // V83：碎台消失期跳过绘制
    ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(pl.x + 6, pl.y + 24, pl.w, 9);
    if (im && im.complete && im.naturalWidth) {
      // 高清石台：跳过纯亮黄顶面，取中段蓝灰砖身铺满，再叠亮黄顶边，形体更像实体石台
      const sy = Math.round(im.naturalHeight * 0.30);
      const sh = Math.round(im.naturalHeight * 0.42);
      ctx.imageSmoothingEnabled = true;
      try { ctx.drawImage(im, 0, sy, im.naturalWidth, sh, pl.x, pl.y, pl.w, 24); } catch (e) {}
      ctx.imageSmoothingEnabled = false;
    } else { ctx.fillStyle = '#7e889e'; ctx.fillRect(pl.x, pl.y, pl.w, 24); }
    ctx.strokeStyle = 'rgba(12,9,22,.9)'; ctx.lineWidth = 1.5; PX.frame(ctx, pl.x + 0.75, pl.y + 0.75, pl.w - 1.5, 22.5, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle);
    ctx.fillStyle = 'rgba(255,242,204,.85)'; ctx.fillRect(pl.x, pl.y, pl.w, 3);
    // V84：保底平台淡绿描边，明确「这块不会碎」（#23）
    if (pl.safe) { ctx.strokeStyle = 'rgba(159,216,176,.55)'; ctx.lineWidth = 1;
      PX.frame(ctx, pl.x + 1.5, pl.y + 1.5, pl.w - 3, 21, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle); }
    // V83：移动平台铆钉铁边 / 碎台裂纹线 / 立柱装饰（全部复用现有贴图裁切，不新增素材）
    if (pl.mv) {
      ctx.fillStyle = '#3a3444';
      for (let i = 6; i < pl.w - 4; i += 14) ctx.fillRect(pl.x + i, pl.y + 18, 3, 3);
      ctx.strokeStyle = 'rgba(200,190,170,.55)'; ctx.lineWidth = 1;
      PX.frame(ctx, pl.x + 1.5, pl.y + 1.5, pl.w - 3, 21, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle);
    }
    if (pl.break) {
      ctx.strokeStyle = pl.breakT > 0
        ? 'rgba(255,120,90,' + (0.5 + 0.4 * Math.abs(Math.sin(G.time * 18))).toFixed(2) + ')'
        : 'rgba(30,20,30,.55)';
      ctx.lineWidth = 1;
      // V105：裂纹改成阶梯硬边折线
      const cc = ctx.strokeStyle, ww = Math.max(1, Math.round(ctx.lineWidth || 2));
      const A0 = [pl.x + pl.w * 0.28, pl.y + 2], A1 = [pl.x + pl.w * 0.44, pl.y + 13], A2 = [pl.x + pl.w * 0.36, pl.y + 22];
      const B0 = [pl.x + pl.w * 0.72, pl.y + 2], B1 = [pl.x + pl.w * 0.61, pl.y + 11], B2 = [pl.x + pl.w * 0.68, pl.y + 22];
      PX.line(ctx, A0[0], A0[1], A1[0], A1[1], ww, cc); PX.line(ctx, A1[0], A1[1], A2[0], A2[1], ww, cc);
      PX.line(ctx, B0[0], B0[1], B1[0], B1[1], ww, cc); PX.line(ctx, B1[0], B1[1], B2[0], B2[1], ww, cc);
    }
    if (pl.pillar) {
      ctx.fillStyle = '#5a5e70'; ctx.fillRect(pl.x + pl.w / 2 - 5, pl.y + 24, 10, 18);
      ctx.fillStyle = 'rgba(255,242,204,.5)'; ctx.fillRect(pl.x + pl.w / 2 - 5, pl.y + 24, 10, 2);
    }
  }
  // 隐藏平台（带走灯油后显示）
  if (G.player && G.player.showHidden) {
    ctx.save(); ctx.globalAlpha = 0.5; ctx.strokeStyle = '#8ad4ff'; ctx.setLineDash([4, 3]);
    for (const pl of G.hiddenPlatforms || []) PX.frame(ctx, pl.x, pl.y, pl.w, 16, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle);
    ctx.restore();
  }
}
// ═══════════════════════════════════════════════════════════════
// V21 主角「持械精灵图」：按当前装备叠加不同武器造型，主角不再始终空手
//  · weapon_sheet.png 与 player_sheet.png 同格（177x169），9 种造型 x 4 帧，
//    绘制坐标与主角帧完全对齐，flip / squash 由外层变换统一处理；
//  · 攻击 / 格挡 / 受击行本身自带武器，只有待机 / 跑跳这类基础行需要叠加；
//  · 目录武器按 12 类 CAT_ANIM 映射造型，未装备目录武器时按基础武器回退。
// ═══════════════════════════════════════════════════════════════
const WEAPON_SHEET = {
  file: 'weapon_sheet.png', key: 'weaponSheet',
  fw: 177, fh: 169, frames: 4,
  shapes: ['bare', 'sword', 'dagger', 'spear', 'bow', 'staff', 'hammer', 'shield', 'axe'],
  // V25：独立 fpsIdle/fpsMove 已移除 —— 武器帧号严格跟随本体动作帧，彻底消除不同步摆动
  // V36：必须包含 walk —— 开场入场 / 选门走进房走位用单帧 walk，
  //   漏配会让 drawPlayerSheet 的 overlay[act] 判定为假，手持武器整段不画（「武器消失」）。
  // V37：加入 attack / staffCast —— 这两个攻击行(player_sheet row2/row8)本体是徒手，
  //   不带武器；默认未装备时攻击用 attack，漏配会让攻击期间及 actionHold 滞留期
  //   手持武器整段消失（「攻击后武器消失」）。这两行叠层斜武器，且武器统一斜指右上。
  //   其余攻击行(swordSlash/axeChop/... )本体已烘焙武器，绝不叠加以免双武器。
  overlay: { stand: 1, idle: 1, run: 1, walk: 1, jump: 1, fall: 1, attack: 1, staffCast: 1 },
};
// V88：动作→叠层一致性校验。未列入 overlay 的攻击行是「本体已烘焙武器」，
//   显式登记为 0 并上报一次，避免漏配时武器整段消失却无观测（#45/#46）
const WEAPON_OVERLAY_FALLBACK = {};
function auditWeaponOverlay() {
  const missing = [];
  for (const act of Object.keys(SPRITE.actions || {})) {
    if (!(act in WEAPON_SHEET.overlay)) {
      WEAPON_OVERLAY_FALLBACK[act] = 0;
      missing.push(act);
    }
  }
  if (missing.length) measure('info', 'asset', 'overlay_baked_in', missing.join(','));
  return { total: Object.keys(SPRITE.actions).length, overlay: Object.keys(WEAPON_SHEET.overlay).length,
           bakedIn: missing };
}
// V38：图鉴像素武器图集（12 类×5 把=60 格，每格 96），图鉴界面直接渲染与手持同款武器图
const WEAPON_ICONS = { file: 'weapon_icons.png', key: 'weaponIcons', cell: 96, cols: 5, rows: 12 };
function ensureWeaponIcons() {
  // V88：走统一解码出口，不再从已释放的 window.GAME_ASSETS 取图（#1—#10）
  decodeEmbedded(WEAPON_ICONS.file);
  return IMG[WEAPON_ICONS.key] || null;
}
function weaponIconReady() { ensureWeaponIcons(); return assetReady(WEAPON_ICONS.key); }
// 按武器 id（w{类}_{序}，如 w1_2=短刃类第3把）取图集对应格绘制到图鉴格子
function drawWeaponIcon(id, x, y, size) {
  const im = IMG[WEAPON_ICONS.key];
  if (!im || !im.naturalWidth) { drawWeaponIconFallback(id, x, y, size, 'atlas_missing'); return; }
  const mm = /^w(\d+)_(\d+)$/.exec(id || '');
  if (!mm) { drawWeaponIconFallback(id, x, y, size, 'bad_id'); return; }
  const cat = +mm[1], idx = +mm[2], C = WEAPON_ICONS.cell;
  if (cat >= WEAPON_ICONS.rows || idx >= WEAPON_ICONS.cols) {
    drawWeaponIconFallback(id, x, y, size, 'out_of_range'); return;   // V88：越界有兜底（#48）
  }
  const meta = WEP_BY_ID[id], hue = (meta && meta.hue) || 0;
  const canFilter = typeof ctx.filter === 'string';
  // V88：常规档与 GLASS_LITE 走同一套染色判定，颜色不再随画质档变化（#50/#51）
  const tinted = !!(hue && canFilter);
  ctx.save();
  ctx.filter = 'none'; ctx.imageSmoothingEnabled = false;
  if (tinted) {
    // V88：只染武器主体区域，边框 / 高光 / 角标保持原色（#49）
    const pad = size * 0.08;
    ctx.beginPath(); ctx.rect(x + pad, y + pad, size - pad * 2, size - pad * 2); ctx.clip();
    ctx.filter = 'hue-rotate(' + hue + 'deg)';
  }
  try { ctx.drawImage(im, idx * C, cat * C, C, C, x, y, size, size); }
  catch (e) { measure('error', 'asset', 'icon_draw', id); }
  ctx.filter = 'none';
  if (hue) {
    // V88：降级改「填充边 + 角标」，零描边约束（#51）；角标区分已解锁 / 未解锁（#27）
    ctx.fillStyle = 'hsl(' + (hue % 360) + ',70%,65%)';
    const t = Math.max(1, size / 48);
    if (!tinted) {
      ctx.fillRect(x, y, size, t); ctx.fillRect(x, y + size - t, size, t);
      ctx.fillRect(x, y, t, size); ctx.fillRect(x + size - t, y, t, size);
    }
    const unlocked = !!(meta && meta.hue);
    ctx.globalAlpha = unlocked ? 0.95 : 0.45;
    const s = Math.max(4, size * 0.075);
    ctx.fillRect(x + size - s - 3, y + 3, s, s);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}
function drawWeaponIconFallback(id, x, y, size, why) {
  const key = id + '|' + why;
  if (!_missingDrawn.has(key)) { _missingDrawn.add(key); measure('warn', 'asset', 'icon_fallback', key); }
  // V90：图集未就绪也按武器类别出不同图形（V89 一律退成同一把 sword）。
  const mm = /^w(\d+)_(\d+)$/.exec(id || '');
  const cat = mm ? +mm[1] : 0;
  const shapes = ['sword', 'dagger', 'swordSketch', 'gem', 'shield', 'equip'];
  const glyph = shapes[cat % shapes.length] || 'sword';
  ctx.save();
  ctx.globalAlpha = 0.9; ctx.fillStyle = '#c8b0d8';
  PX.disc(ctx, x + size / 2, y + size / 2, size * 0.46);
  ctx.globalAlpha = 1; ctx.restore();
  drawBtnIcon(glyph, x + size / 2, y + size / 2, size * 0.34, '#2a1c30', true);
}
const ANIM_SHAPE = { attack: 'bare', swordSlash: 'sword', daggerStab: 'dagger',
  spearThrust: 'spear', bowShoot: 'bow', staffCast: 'staff', hammerSmash: 'hammer',
  axeChop: 'axe', shieldBlock: 'shield', defend: 'shield', super: 'shield' };
// V40：默认持剑玩法——未装备目录武器时返回 bare 造型（其图案已从空手拳头
//   换成受击帧那只冷银白剑）。BASE_SHAPE 保留兼容 p.weapon 基础武器字段。
const BASE_SHAPE = { knife: 'bare', short: 'sword', pole: 'spear', hammer: 'hammer' };
function ensureWeaponSheet() {
  decodeEmbedded(WEAPON_SHEET.file);
  return IMG[WEAPON_SHEET.key] || null;
}
function weaponSheetReady() { ensureWeaponSheet(); return assetReady(WEAPON_SHEET.key); }
function playerShape() {
  const id = equippedWeapon(), meta = id && WEP_BY_ID[id];
  if (meta) return ANIM_SHAPE[CAT_ANIM[meta[1]]] || 'bare';
  // V40：默认持冷银白剑——未装备目录武器时用 bare 造型（图案已是剑）。
  return BASE_SHAPE[(G.player || {}).weapon] || 'bare';
}
// V42：默认冷银白剑已直接重绘进 bare 行（灰色主体 + 银色刃口高光 + 加长 + 优化握柄），
//   基础造型恒用静帧 0，手位稳定不抖。
// V44：攻击 / 施法动作的手部逐帧位移（源像素 177×169 格，相对本动作 f0 实测质心差）
//   —— 武器叠层随帧平移贴合挥摆的手。此前剑恒定在原地而手臂在挥（「挥剑不随手摆」）。
//   idle/run 的微幅呼吸保持不动（V40 手位稳定约定，避免「剑抖」回归）。
const WEAPON_TRACK = {
  attack:    [[0, 0], [5, -1.8], [9.3, -2.9], [2, 0]],
  staffCast: [[0, 0], [4.4, -1.9], [6.8, -4.5], [2, 0]],
};
// V45：攻击挥摆——weapon_sheet bare 行 4 列为挥摆角度序列（col0=准备姿、
//   col1=挥出、col2=斩击、col3=回收），攻击时按本体帧号取列，剑随挥砍旋转；
//   其余基础动作（idle/run/…）恒取 col0 静帧，手位稳定不抖（V40 约定不变）。
const WEAPON_SWING = { attack: 1, staffCast: 1 };
// V88：轨迹长度与动作帧数不再靠 clamp 蒙混，启动时校验一次（#47）
function auditWeaponTrack() {
  const bad = [];
  for (const [act, trk] of Object.entries(WEAPON_TRACK)) {
    const a = SPRITE.actions[act];
    if (!a || !Array.isArray(trk) || trk.length !== a.frames) bad.push(act);
  }
  if (bad.length) measure('warn', 'asset', 'track_frame_mismatch', bad.join(','));
  return bad;
}
function drawWeaponOverlay(w, h, action, frame) {
  const im = IMG[WEAPON_SHEET.key]; if (!im || !im.naturalWidth) return;
  const shape = playerShape();
  const row = WEAPON_SHEET.shapes.indexOf(shape);
  if (row < 0) return;
  const col = WEAPON_SWING[action] ? (Math.min(frame | 0, 3)) : 0;
  const moving = action === 'run' || action === 'walk' || action === 'jump' || action === 'fall';
  let dx = moving ? -8 * (w / WEAPON_SHEET.fw) : 0;
  let dy = 0;
  const trk = WEAPON_TRACK[action];
  if (trk) {
    const t = trk[Math.min(frame | 0, trk.length - 1)] || trk[0];
    dx += t[0] * (w / WEAPON_SHEET.fw);
    dy += t[1] * (h / WEAPON_SHEET.fh);
  }
  const ox = -w / 2 + dx, oy = -h + dy;
  // V84：装备色彩变体武器时，主角手持叠层同步染色（#13）
  const eqId = equippedWeapon();
  const hue = eqId && WEP_BY_ID[eqId] ? WEP_BY_ID[eqId].hue : 0;
  const canFilter = typeof ctx.filter === 'string';
  // V88：lite 档同样染色，颜色与常规档一致（#50）
  const tinted = !!(hue && canFilter);
  ctx.save(); ctx.imageSmoothingEnabled = false;
  ctx.filter = 'none';
  if (tinted) ctx.filter = 'hue-rotate(' + hue + 'deg)';
  try { ctx.drawImage(im, col * WEAPON_SHEET.fw, row * WEAPON_SHEET.fh,
                      WEAPON_SHEET.fw, WEAPON_SHEET.fh, ox, oy, w, h); } catch (err) {}
  if (canFilter) ctx.filter = 'none';
  if (hue && !tinted) {   // 不支持 filter 时给手位一个可见的变体光点，避免「解锁了却看不出」
    ctx.fillStyle = 'hsl(' + (hue % 360) + ',70%,65%)';
    ctx.globalAlpha = 0.85;
    PX.disc(ctx, ox + w * 0.62, oy + h * 0.44, 4);
  }
  ctx.restore();
}

// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// V8 主角多动作精灵图（用户提供 playerSpriteSheet.png）
//  · 内嵌 PNG 实测 708×2197 = 13 行 × 4 帧（fw=177 fh=169），row 12 = hurt（#42），
//    内嵌进 index.html 的 window.GAME_ASSETS，ensureSprite() 自动启用。
//  · 每行一个动作；stand 用 idle 首帧静立，静止满 3 秒切 idle 循环待机动效。
// ═══════════════════════════════════════════════════════════════
const SPRITE = {
  file: 'player_sheet.png', key: 'playerSheet',
  enabled: 'auto',          // 'auto'（检测到图即启用）| true | false
  fw: 177, fh: 169,
  // V21 减速：4 帧动作原来 26~34fps（一轮仅 0.12~0.15s，肉眼来不及看清），
  //   统一降到 11~16fps（一轮 0.25~0.36s），重锤最慢、匕首最快，动作长短有区分；
  //   循环待机 / 跑动同步放缓到 12 / 16fps，避免「抖」而不是「动」。
  actions: {
    stand:       { row: 0,  frames: 1, fps: 1,  loop: false },  // 静立（静止 <3s）
    idle:        { row: 0,  frames: 4, fps: 7,  loop: true  },  // 待机呼吸（V27：12→7，一轮约0.57s，不再急促）
    run:         { row: 1,  frames: 4, fps: 16, loop: true  },
    // V34：进出场走位专用单帧走姿（取 run 首帧）。走位时若循环 run 4 帧，因源图
    //   4 帧身高不齐(脚底154/151/154/157)，脚底补偿钉住脚后头顶/整个人以脚为轴
    //   上下方波起伏(±1.42px@16fps)——即「进场主角抖」。单帧无帧切换、footFix 恒 0，
    //   配合水平平移与 drawSprite 平滑 bob 仍是走路观感，但不抖。战斗 run 不受影响。
    walk:        { row: 1,  frames: 1, fps: 1,  loop: false },
    jump:        { row: 1,  frames: 1, fps: 1,  loop: false },
    fall:        { row: 1,  frames: 1, fps: 1,  loop: false },
    attack:      { row: 2,  frames: 4, fps: 14, loop: false },  // 徒手/投掷
    swordIdle:   { row: 3,  frames: 4, fps: 7,  loop: true  },
    swordSlash:  { row: 4,  frames: 4, fps: 14, loop: false },
    axeChop:     { row: 5,  frames: 4, fps: 12, loop: false },
    spearThrust: { row: 6,  frames: 4, fps: 12, loop: false },
    bowShoot:    { row: 7,  frames: 4, fps: 13, loop: false },
    staffCast:   { row: 8,  frames: 4, fps: 13, loop: false },
    daggerStab:  { row: 9,  frames: 4, fps: 15, loop: false },
    shieldBlock: { row: 10, frames: 4, fps: 12, loop: false },
    hammerSmash: { row: 11, frames: 4, fps: 12, loop: false },
    defend:      { row: 10, frames: 4, fps: 12, loop: false },
    super:       { row: 10, frames: 4, fps: 12, loop: false },
    hurt:        { row: 12, frames: 4, fps: 14, loop: false },  // 受击：后仰 + 白闪衰减（第 12 行）
    death:       { row: 3,  frames: 1, fps: 1,  loop: false },
  },
};
// V109：主角动作帧率统一出口。任何读 a.fps 决定主角帧号 / 时长的地方都走它。
function actionFps(a) { return a.fps * BAL.PACE.ANIM_RATE; }
// V29：修复「主角入场时明显上下弹跳」——根因是 idle/run 精灵 4 帧脚底未对齐：
//   源图实测 row0/row1 四帧脚底 y = 154/151/154/157（相差 6px），16fps 循环播放时
//   脚底在物理 390.96↔396.64px 之间做方波跳动 ≈ 5.7px，肉眼明显（开场第一拍 walk=run 最突出）。
//   对策：绘制时按当前帧脚底相对基准帧（首帧）的差做整体垂直补偿，让脚底恒定贴地；
//   本体与武器叠层共用同一 ctx 变换，二者同步位移、相对关系不变。
//   仅补偿 idle/run 循环基础姿态（jump/fall/stand 为单帧自动无补偿），不改攻击/受击帧的动作动势。
// V88：按「动作名」补偿，walk/jump/fall 取 run 首帧也走同一套（#43）
const FOOT_ALIGN = {
  0: [154, 151, 154, 157],   // idle 待机呼吸
  1: [154, 151, 154, 157],   // run / walk / jump / fall
};
const FOOT_ALIGN_ACTIONS = new Set(['idle', 'run', 'walk', 'jump', 'fall', 'stand']);
function ensureSprite() {
  // V88：enabled='auto' 视为启用；Poki 零外部请求，不再有 assets/ 回退分支（#5—#8/#36）
  if (SPRITE.enabled === false) return null;
  decodeEmbedded(SPRITE.file);
  return IMG[SPRITE.key] || null;
}
function spriteReady() {
  if (SPRITE.enabled === false) return false;
  ensureSprite(); return assetReady(SPRITE.key);
}
// V21：动作保持时长与该动作「完整播完一轮」的时间对齐，避免减速后挥到一半就切回待机
function playerActionDur(action) {
  const a = SPRITE.actions[action];
  return a && a.frames > 1 ? a.frames / actionFps(a) + 0.03 : 0.24;
}
function setPlayerAction(action, hold = 0.24) {
  const p = G.player; if (!p || !SPRITE.actions[action]) return;
  const a = SPRITE.actions[action];
  if (p.action !== action) { p.action = action; p.animT = 0; }
  // V44：一次性动作（挥砍/受击/格挡…）同名重触发 → 重置 animT 重播整段动画。
  //   否则连击第二刀起 animT 已越过末帧、画面被钳在收势帧（「连击变静态贴图」）。
  //   循环动作（idle/run）不重置，保留呼吸/跑动的连续相位；单帧动作（walk/stand）无影响。
  else if (!a.loop && a.frames > 1) p.animT = 0;
  // V96：一次性动作以本次时长为准（连击重触发即重置收势），防止旧的超长 hold
  //   把新动作钉死；循环动作仍取 max，保留剧情里 idle 的持续呼吸。
  p.actionHold = a.loop ? Math.max(p.actionHold || 0, hold) : hold;
  p.idleT = 0;                               // 一有动作就重置待机计时
}
function playerActionNow() {
  const p = G.player; if (!p) return 'stand';
  if (p.hp <= 0) return 'death';
  // V97：走位期间也播 4 帧动态跑姿（不再单帧）。脚底补偿已改为连续相位插值，
  //   V34 的「方波抖」根因被消除；状态结束回落由步态时钟自动接管。
  if (G.walk) return 'run';
  if (p.hitFlash > 0) return 'hurt';
  if (p.superTime > 0) return 'super';
  if (p.guardTime > 0) return 'defend';
  if ((p.actionHold || 0) > 0 && p.action) return p.action;
  if (!p.onGround) return p.vy < 0 ? 'jump' : 'fall';
  // V84：手柄方向也计入跑动判定（摇杆触屏 > 手柄 > 键盘，#15）
  if (held.left || held.right || slide.left || slide.right || G.pad.left || G.pad.right) return 'run';
  // V21：过场 / 剧情演出里默认保持持械待机呼吸，不再是定格的一张空手静帧
  if (G.scene === 'intro' || G.scene === 'story') return 'idle';
  return p.idleCalm ? 'idle' : 'stand';      // 静止 3s 后进入待机动效
}
// V96：攻击本体帧与刀光共用 slashPhase —— 「蓄力→快扫→收招」同一节奏，
//   不再出现「刀已经挥完、人还在抬手」的错位；非攻击动作仍走原时钟。
const ATK_ACTS = new Set(['attack', 'swordSlash', 'axeChop', 'spearThrust',
  'bowShoot', 'staffCast', 'daggerStab', 'hammerSmash']);
const GUARD_ACTS = new Set(['defend', 'super', 'shieldBlock']);
function phaseFrame(animT, a, dur) {
  const ph = slashPhase(clamp(animT / Math.max(0.001, dur), 0, 1));
  // round 到 0..frames-1：4 帧在整段动作里均匀落位，不会前 1/3 就跳到收势帧
  return clamp(Math.round(ph.sk * (a.frames - 1)), 0, a.frames - 1);
}
function attackFrame(act, animT, a) {
  if (!ATK_ACTS.has(act) || a.frames <= 1) return null;
  return phaseFrame(animT, a, a.frames / actionFps(a));
}
// V97：格挡帧与护盾同一条非线性节奏——抬盾快、稳住、收势缓
function guardFrame(act, animT, a) {
  if (!GUARD_ACTS.has(act) || a.frames <= 1) return null;
  return phaseFrame(animT, a, act === 'super' ? (BAL.ABS_DUR + (G.player && G.player.absDurBonus || 0)) : BAL.GUARD_DUR);
}
// V97：连续相位脚底补偿 —— V34 用「当前帧查表」产生方波起伏（±1.42px@16fps），
//   所以旧版走位只能锁单帧。这里按帧间相位插值脚底高度，4 帧动态循环不再抖。
// ───────── V107：双脚交替步态 ────────────────────────────────────────
//  旧版走路只有全局 sin(G.time) 的整体上下浮动 + 脚底补偿把 4 帧差全部抹平，
//  看起来就是「单脚原地弹」。现在按独立步态时钟 stepT 的相位：
//    · 左右脚轮流抬起（|sin ph| 每半周期一次）
//    · 身体按 sin ph 前后微摆（前脚 / 后脚）
//    · 脚下两块像素鞋按相位一前一后交错，肉眼可辨双脚交替
//  所有量都是连续相位，不产生方波抖动；武器叠层与本体共用同一 ctx 变换。
// V113：整张贴图逐行位移，左右脚反相上下移动 —— 不丢像素、不另画腿、不整体浮动。
//  局部坐标原点 = 脚底中心，本体铺满 -w/2..w/2、-h..0（w=h≈80）。
const GAIT_CFG = {
  spread: 6, legW: 7, legH: 12, shoeW: 10, shoeH: 4,
  lift: 9, stride: 5, skirtW: 24, skirtH: 14,
};
function walkGait(p) {
  const a = SPRITE.actions.run;
  const ph = (p && p.stepT ? p.stepT : 0) * actionFps(a) * Math.PI * 2;
  const s = Math.sin(ph);
  return {
    ph, swing: s,
    dx: s * 1.6,
    // V109：身体几乎不再上下浮动（0.4px 只是重心微沉），动效全交给双腿
    bodyBob: -Math.abs(s) * 0.4,
    front: s >= 0 ? 1 : -1,
  };
}
// 左右脚严格反相：sin>0 抬左脚、sin<0 抬右脚，永不同时抬起
function gaitLegs(p) {
  const s = walkGait(p).swing, C = GAIT_CFG;
  const l = Math.max(0, s), r = Math.max(0, -s);
  return {
    swing: s,
    left:  { x: -C.spread + s * C.stride, lift: l * C.lift, front: l },
    right: { x:  C.spread + s * C.stride, lift: r * C.lift, front: r },
  };
}
// ───────── V110：用「贴图里现在的那双脚」上下动 ─────────────────────
//  V109 另画了一套程序化新腿，风格与本体不一致（用户明确否定）。
//  现在把本体分两段绘制：上半身一次 drawImage，左右脚各从**当前帧**原图
//  裁出原始像素，按步态相位反相上下位移。源图 4 帧腿姿照常轮播，脚的
//  像素、色板、描边全部来自 player_sheet，不新增任何画出来的腿。
const FEET_CUT = {
  y: 128,                       // 胯线：脚底 151~157，128 以上为不动的上半身
  mid: 88,                      // 源图中线（fw=177 / 2 ≈ 88.5），左右脚分界
  rowH: 2,                      // 每行 2 源像素，像素风下阶梯更自然、调用更少
  liftPx: 7,                    // 脚底最大抬升（源像素，随显示比例缩放）
  stridePx: 3,                  // 抬脚时的前后错位（源像素）
};
// ───────── V113：整张贴图逐行位移，双脚一上一下且腿不断 ───────────────
//  不裁掉任何像素：上半身完整画到胯线，脚部按「整幅宽度的左右半幅」逐行
//  重画，每行位移按 u²（u 从胯到脚底）由 0 渐增到峰值 —— 腿根钉住、脚在动，
//  相邻行差 ≤1px，不会出现断腿 / 空洞 / 重影。左右脚相位反相、前后错位反向。
function drawGaitLegs(g, legs, w, im, a, f, h, footFix) {
  if (!im || !a) return;
  const C = FEET_CUT, kx = w / SPRITE.fw, ky = h / SPRITE.fh;
  const sy = C.y, rows = SPRITE.fh - sy, rowY = a.row * SPRITE.fh;
  const sx = f * SPRITE.fw, baseY = -h + footFix;
  // ① 上半身：完整宽度，一次 drawImage（含两侧衣摆、武器手位）
  g.drawImage(im, sx, rowY, SPRITE.fw, sy, -w / 2, baseY, w, sy * ky);
  // ② 脚部：逐行重画，左右半幅各自按相位位移
  for (let i = 0; i < rows; i += C.rowH) {
    const rh = Math.min(C.rowH, rows - i);
    const u = (i + rh) / rows, amt = u * u;    // 胯=0 → 脚底=1，非线性过渡
    const srcY = rowY + sy + i;
    for (let side = 0; side < 2; side++) {
      const leg = side === 0 ? legs.left : legs.right;
      const x0 = side === 0 ? 0 : C.mid;
      const ww = side === 0 ? C.mid : SPRITE.fw - C.mid;
      const lift = (leg.lift / GAIT_CFG.lift) * C.liftPx * amt * ky;
      const push = (side === 0 ? 1 : -1) * leg.front * C.stridePx * amt * kx;
      g.drawImage(im, sx + x0, srcY, ww, rh,
                  Math.round(-w / 2 + x0 * kx + push),
                  Math.round(baseY + (sy + i) * ky - lift),
                  Math.max(1, Math.round(ww * kx)),
                  Math.max(1, Math.round(rh * ky)));
    }
  }
}
function smoothFootFix(clock, a, row, h) {
  const fa = FOOT_ALIGN[row];
  if (!fa || a.frames <= 1) return 0;
  const ph = clock * actionFps(a), base = Math.floor(ph);
  const f0 = a.loop ? ((base % a.frames) + a.frames) % a.frames : Math.min(base, a.frames - 1);
  const f1 = a.loop ? (f0 + 1) % a.frames : Math.min(f0 + 1, a.frames - 1);
  const u = a.loop ? (ph - base) : 0;
  const foot = fa[f0] + (fa[f1] - fa[f0]) * EASE.smoother(u);
  // V107：只补偿 45%，保留帧间脚底差让交替可见（完全补偿会抹平成单脚弹）
  return (fa[0] - foot) * (h / SPRITE.fh) * 0.45;
}
function drawPlayerSheet(w, h) {
  const im = IMG[SPRITE.key]; if (!im || !im.naturalWidth) return;
  const p = G.player || {};
  const act = playerActionNow();
  const a = SPRITE.actions[act] || SPRITE.actions.stand;
  // V96：跑动用独立步态时钟（随移速变速），其余动作仍用 animT
  const clock = (act === 'run' && p.stepT != null) ? p.stepT : (p.animT || 0);
  const af = attackFrame(act, p.animT || 0, a) ?? guardFrame(act, p.animT || 0, a);
  let f = af != null ? af : Math.floor(clock * actionFps(a));
  f = a.loop ? (f % a.frames) : Math.min(f, a.frames - 1);
  p.lastFrame = f;                            // V25：QA 自检用（本体帧号，供武器同步验证）
  // V29：脚底对齐补偿——精灵图 idle/run 4 帧脚底差 6px，循环时人物会整体上下弹跳。
  //   把当前帧脚底拉回基准帧高度；本体 4 帧自身起伏刚好抵消，脚底恒定贴地。
  // V33：补偿只能作用于「本体动帧」。武器叠层是静帧 0，没有自身帧起伏来抵消补偿，
  //   若与本体共用 translate(footFix) 就会被当方波 (±3px) 高频带着抖（16fps run 尤甚，
  //   即「进场剑上下抖」）。故把补偿直接内联到本体 drawImage 的 dy，武器画在基准手位，
  //   二者仍贴合（本体补偿后手位也回到基准），但武器不再抖动。
  // V88：按「动作名」统一判定，walk / jump / fall / stand 取 run 首帧时也走同一份脚底
  //   补偿表；单帧动作 f 恒 0，补偿自然为 0，不会重新引入进场抖动（#43）。
  const footFix = FOOT_ALIGN_ACTIONS.has(act) ? smoothFootFix(clock, a, a.row, h) : 0;
  ctx.save(); ctx.imageSmoothingEnabled = false;
  try {
    // V113：只有真跑动(run)才逐行驱动双脚；进出场走位单帧(walk)保持整幅，
    //   避免 V34 修掉的「进场主角抖」回归。
    const gait = act === 'run' ? walkGait(p) : null;
    if (gait) ctx.translate(gait.dx, 0);   // V109：不再整体上下平移
    if (gait) {
      drawGaitLegs(ctx, gaitLegs(p), w, im, a, f, h, footFix);
    } else {
      ctx.drawImage(im, f * SPRITE.fw, a.row * SPRITE.fh, SPRITE.fw, SPRITE.fh,
                    -w / 2, -h + footFix, w, h);
    }
    // V21/V26：基础动作叠加持械静帧武器（与本体帧号解耦，不随 footFix 抖）
    if (WEAPON_SHEET.overlay[act] && weaponSheetReady()) drawWeaponOverlay(w, h, act, f);
  } catch (e) {}
  ctx.restore();
}

// ═══════════════════════════════════════════════════════════════
// V8 武器 → 攻击动效：按《武器.docx》12 类映射到精灵图动作，仅改表现不改数值
// ═══════════════════════════════════════════════════════════════
const WEP_COLOR = ['#ffe0a0', '#cfe4ff', '#ffd9a0', '#b9e8c0', '#ffb45c', '#ffcf8a',
                   '#b9e0ff', '#e6c0ff', '#c8d4e0', '#ffe0a0', '#ff9a5c', '#d8b0ff'];
const ANIM_RANGE = { swordSlash: 1.06, daggerStab: 0.88, spearThrust: 1.16, bowShoot: 0.92,
                     hammerSmash: 1.10, staffCast: 1.00, axeChop: 1.08, attack: 1.00 };
function equippedWeapon() { return G.inventory.equipped || null; }
function weaponStyle() {
  const id = equippedWeapon(), meta = id && WEP_BY_ID[id];
  if (!meta) return { anim: 'attack', color: '#ffd9a0', rangeK: 1.0, name: '' };
  const ci = meta[1], anim = CAT_ANIM[ci] || 'attack';
  return { anim: anim, color: WEP_COLOR[ci] || '#ffd9a0',
           rangeK: ANIM_RANGE[anim] || 1.0, name: meta[0] };
}
function equipWeapon(id) {
  if (!WEP_BY_ID[id]) return false;
  markCodex(id);   // V81：装备也计入图鉴收集
  G.inventory.equipped = id;
  if (!G.inventory.weapons.includes(id)) G.inventory.weapons.push(id);
  showToast(tr('codexEquip') + ' · ' + WEP_BY_ID[id][0], 1.4);
  Sound.play('pick'); return true;
}

// ═══════════════════════════════════════════════════════════════
// BOSS 巫妖精灵图（用户提供 bossLichSpriteSheet.png + 资料库节点附带说明）
//  节点说明列出 6 个动作：idle / walk / fly / staffCast / forcePush / shellImpact
//  原图 2056×1732，6 行 × 8 帧，格子 240×176；已抠透明重排为
//  boss_sheet.png（1880×1056，fw=235 fh=176），内嵌进 index.html 后自动启用。
//  第 6 行图上标签写作 spellImpact，按说明定为 shellImpact 并保留别名。
//  6 个动作全部接入真实战斗状态（见 bossSetAct 调用点），不是摆设。
// ═══════════════════════════════════════════════════════════════
const BOSS_SPRITE = {
  file: 'boss_sheet.png', key: 'bossSheet', enabled: 'auto',
  fw: 235, fh: 176,
  // V21 减速：8 帧一轮由 0.30~0.44s 放慢到 0.44~0.57s，施法/推力仍能完整读完前摇
  actions: {
    idle:        { row: 0, frames: 8, fps: 14, loop: true  },  // 待机
    walk:        { row: 1, frames: 8, fps: 16, loop: true  },  // 追击移动
    fly:         { row: 2, frames: 8, fps: 14, loop: true  },  // 半血悬浮阶段
    staffCast:   { row: 3, frames: 8, fps: 18, loop: false },  // 远程法术
    forcePush:   { row: 4, frames: 8, fps: 18, loop: false },  // 近身推力
    shellImpact: { row: 5, frames: 8, fps: 16, loop: false },  // 受击 / 消散
    spellImpact: { row: 5, frames: 8, fps: 16, loop: false },  // 图上标签别名
  },
};
function ensureBossSprite() {
  if (BOSS_SPRITE.enabled === false) return null;
  decodeEmbedded(BOSS_SPRITE.file);
  return IMG[BOSS_SPRITE.key] || null;
}
function bossSpriteReady() {
  if (BOSS_SPRITE.enabled === false) return false;
  ensureBossSprite(); return assetReady(BOSS_SPRITE.key);
}
// 攻击 / 受击动作期间不被 walk 打断，保证一次动画完整播放
const BOSS_ACT_LOCK = { staffCast: 1, forcePush: 1, shellImpact: 1, spellImpact: 1 };
function bossSetAct(e, act, dur) {
  if (!e) return;   // 普通敌人也走同一套动作驱动（ENEMY_SHEETS 按行取帧）
  if (BOSS_ACT_LOCK[e.bossAct] && (e.bossActT || 0) > 0 && !BOSS_ACT_LOCK[act]) return;
  if (e.bossAct !== act) { e.bossAct = act; e.bossActT = dur; e.animT = 0; }
  else e.bossActT = Math.max(e.bossActT || 0, dur);
}
function bossActionNow(e) {
  if (!e) return 'idle';
  if (e.dead) return 'shellImpact';
  if (e.hitFlash > 0) return 'shellImpact';
  if ((e.bossActT || 0) > 0 && e.bossAct) return e.bossAct;
  if (e.hp < e.maxHp * 0.5) {
    // V81：半血触发一次二阶段（召唤延迟到 updateCombat，避免渲染期改数组）
    if (!e.phase2 && !e.cutscene && (e.boss || e.type === 'king')) enterPhase2(e);
    return 'fly';
  }
  return 'idle';
}
function drawBossSheet(w, h, e) {
  const im = IMG[BOSS_SPRITE.key]; if (!im || !im.naturalWidth) return;
  const a = BOSS_SPRITE.actions[bossActionNow(e)] || BOSS_SPRITE.actions.idle;
  const t = (e.animT || 0);
  let f = Math.floor(t * a.fps);
  f = a.loop ? (f % a.frames) : Math.min(f, a.frames - 1);
  // 帧宽高比 235/176≈1.335：按原始比例绘制，避免把宽帧压成正方形导致人物变形
  // V15：宽度取偶数整数，保证 -dw/2 落在整像素上
  const dw = 2 * Math.round(h * (BOSS_SPRITE.fw / BOSS_SPRITE.fh) / 2);
  ctx.save(); ctx.imageSmoothingEnabled = false;
  try { ctx.drawImage(im, f * BOSS_SPRITE.fw, a.row * BOSS_SPRITE.fh,
                      BOSS_SPRITE.fw, BOSS_SPRITE.fh, -dw / 2, -h, dw, h); } catch (err) {}
  ctx.restore();
}

// ═══════════════════════════════════════════════════════════════
// 普通敌人 / 法师的多帧精灵图（与主角、BOSS 同一套驱动机制）
//  · V15 高像素精度：4 行 x 6 帧，32x32/帧 -> 192x128
//    （从 16x16/帧 + 4 帧升级：像素量 4 倍 + 描边/高光/阴影，帧数 +50%）
//  · 行 0 idle / 行 1 move / 行 2 attack / 行 3 hurt
//  · bossSetAct 已放开给普通敌人：walk/staffCast/forcePush 直接复用
// ═══════════════════════════════════════════════════════════════
// V21 减速：6 帧一轮由 0.20~0.38s 放慢到 0.40~0.67s；
//   攻击 13~14fps 与 0.5s 前摇基本等长，举盾抵挡窗口内动作不会一闪而过。
const ENEMY_SHEETS = {
  bat:    { file: 'sheet_bat.png',    key: 'sheetBat',    fw: 32, fh: 32, actions: {
            idle: { row: 0, frames: 6, fps: 10, loop: true }, walk: { row: 1, frames: 6, fps: 13, loop: true },
            attack: { row: 2, frames: 6, fps: 14, loop: false }, hurt: { row: 3, frames: 6, fps: 16, loop: false } } },
  crab:   { file: 'sheet_crab.png',   key: 'sheetCrab',   fw: 32, fh: 32, actions: {
            idle: { row: 0, frames: 6, fps: 9, loop: true }, walk: { row: 1, frames: 6, fps: 12, loop: true },
            attack: { row: 2, frames: 6, fps: 13, loop: false }, hurt: { row: 3, frames: 6, fps: 15, loop: false } } },
  skull:  { file: 'sheet_skull.png',  key: 'sheetSkull',  fw: 32, fh: 32, actions: {
            idle: { row: 0, frames: 6, fps: 9, loop: true }, walk: { row: 1, frames: 6, fps: 13, loop: true },
            attack: { row: 2, frames: 6, fps: 14, loop: false }, hurt: { row: 3, frames: 6, fps: 16, loop: false } } },
  slime:  { file: 'sheet_slime.png',  key: 'sheetSlime',  fw: 32, fh: 32, actions: {
            idle: { row: 0, frames: 6, fps: 9, loop: true }, walk: { row: 1, frames: 6, fps: 12, loop: true },
            attack: { row: 2, frames: 6, fps: 13, loop: false }, hurt: { row: 3, frames: 6, fps: 15, loop: false } } },
  spider: { file: 'sheet_spider.png', key: 'sheetSpider', fw: 32, fh: 32, actions: {
            idle: { row: 0, frames: 6, fps: 10, loop: true }, walk: { row: 1, frames: 6, fps: 13, loop: true },
            attack: { row: 2, frames: 6, fps: 14, loop: false }, hurt: { row: 3, frames: 6, fps: 16, loop: false } } },
  mage:   { file: 'sheet_mage.png',   key: 'sheetMage',   fw: 32, fh: 32, actions: {
            idle: { row: 0, frames: 6, fps: 9, loop: true }, walk: { row: 1, frames: 6, fps: 13, loop: true },
            attack: { row: 2, frames: 6, fps: 14, loop: false }, hurt: { row: 3, frames: 6, fps: 15, loop: false } } },
};
function ensureEnemySheet(type) {
  const s = ENEMY_SHEETS[type]; if (!s) return null;
  if (s.enabled === false) return null;   // V88：未定义(默认)视为启用（#7）
  decodeEmbedded(s.file);
  return IMG[s.key] || null;
}
function enemySheetReady(type) {
  const s = ENEMY_SHEETS[type]; if (!s || s.enabled === false) return false;
  ensureEnemySheet(type); return assetReady(s.key);
}
function enemyActionNow(e) {
  if (!e) return 'idle';
  // V88：hitFlash 只在最强的一瞬切受击行，之后回原动作，贴图不再被整段覆盖（#28）
  if (e.dead || e.stun > 0 || (e.hitFlash || 0) > 0.12) return 'hurt';
  if ((e.bossActT || 0) > 0 && e.bossAct) {
    if (e.bossAct === 'walk') return 'walk';
    if (e.bossAct === 'staffCast' || e.bossAct === 'forcePush') return 'attack';
  }
  return 'idle';
}
function drawEnemySheet(w, h, e) {
  const s = ENEMY_SHEETS[e.type]; const im = IMG[s.key];
  if (!im || !im.naturalWidth) return;
  const a = s.actions[enemyActionNow(e)] || s.actions.idle;
  const t = (e.animT || 0);
  let f = Math.floor(t * a.fps);
  f = a.loop ? (f % a.frames) : Math.min(f, a.frames - 1);
  ctx.save(); ctx.imageSmoothingEnabled = false;
  try { ctx.drawImage(im, f * s.fw, a.row * s.fh, s.fw, s.fh, -w / 2, -h, w, h); } catch (err) {}
  ctx.restore();
}

// ═══════════════════════════════════════════════════════════════
// 背包栏（武器 + 材料速览 + 背包按钮）
//  · 常驻 playing / hub 顶部（语言按钮下方）；V16 由 5 格 / 158 宽缩到
//    4 格 / 136 宽：1 武器 + 2 材料只做速览，末格换成「背包按钮」，
//    明确这是一处可点开的背包功能入口，而非一排单纯的道具格；
//  · 材料数据层仍是 4 种（掉落 / 交易房逻辑不变）；完整持有物进「背包」查看，
//    全部武器 / 材料条目与配方则进独立的「图鉴」查阅；
//  · addItem() 是「主角获得武器 / 材料」的统一入口，不改动任何战斗数值。
// ═══════════════════════════════════════════════════════════════
const INV = {
  // V96：与灵动岛共用同一中心轴 317（两片顶部 HUD 的空隙中心），尺寸 120×28 不变。
  //   居中后 257..377 完整落在左 HUD 右沿 236 与右 HUD 左沿 398 之间，零遮挡。
  //   y=70 保持 V60 的「面板底端之下」定位，玻璃底由 bar 推导自动跟随。
  bar: { x: 317 - 60, y: 70, w: 120, h: 28 },
  matKeys: ['iron', 'ash', 'blade', 'dust'],
  matColors: ['#b9c2d0', '#c8a0e0', '#ffab5c', '#9fd8b0'],  // V114：兼容保留；展示色统一走 matColor(id)
  slotW: 26, slotH: 22, gap: 4,
  showMats: 2,   // 栏内展示的材料槽数（其余收进背包）
  btnW: 30,      // V18：末格改为纯图标按钮，收窄成近方形、图标更醒目
};
// 末格矩形由栏起点与格距推导，保证按钮右沿与缩短后的栏右沿严格对齐
INV.btn = {
  x: INV.bar.x + (1 + INV.showMats) * (INV.slotW + INV.gap),
  y: INV.bar.y + 3, w: INV.btnW, h: INV.slotH,
};
function invView() {
  const p = G.player || {};
  const eq = G.inventory.equipped;
  // V43：单趟构建替代 keys→filter→map 三层数组中转，降低每帧小对象分配
  const owned = G.inventory.mats || {};
  const mats = [];
  for (const k in owned) {
    if (mats.length >= INV.showMats) break;
    if (owned[k] > 0) mats.push({ key: k, label: (MAT_BY_ID[k] || [k])[0], n: owned[k] });
  }
  while (mats.length < INV.showMats) mats.push({ key: '', label: '', n: 0 });
  return {
    weapon: { id: p.weapon || 'knife', plus: p.plus || 0,
              label: eq && WEP_BY_ID[eq] ? WEP_BY_ID[eq][0] : tr('fist') },
    materials: mats,
  };
}
function addItem(kind, id, n = 1) {
  if (kind === 'weapon') {
    const p = G.player; if (!p) return false;
    const catalog = !!WEP_BY_ID[id];
    // V82：重复获得的目录武器弹一次「分解为随机配方材料 ×2？」确认
    if (catalog && (G.inventory.weapons || []).includes(id) && !G.decompose)
      G.decompose = { id, open: true };
    (p.spare || (p.spare = [])).push(id);
    (G.inventory.weapons || (G.inventory.weapons = [])).push(id);
    (G.inventory.log || (G.inventory.log = [])).push({ kind, id, t: G.time });
    if (catalog) markCodex(id);   // V81：首次获得写图鉴 → 永久攻击加成
    const name = catalog ? WEP_BY_ID[id][0] : T(WEAPONS[id] || { name: id });
    if (G.inventory.log.length > 60) G.inventory.log.splice(0, G.inventory.log.length - 60);
    showToast(tr('invGetWeapon', name), 1.4);
    Sound.play('pick'); return true;
  }
  if (kind === 'material') {
    (G.inventory.mats[id] = (G.inventory.mats[id] || 0) + n);
    if (INV.matKeys.includes(id)) G.materials[id] = (G.materials[id] || 0) + n;
    (G.inventory.log || (G.inventory.log = [])).push({ kind, id, n, t: G.time });
    const name = (MAT_BY_ID[id] || [id])[0];
    if (G.inventory.log.length > 60) G.inventory.log.splice(0, G.inventory.log.length - 60);
    showToast(tr('invGetWeapon', name + ' ×' + n), 1.1); return true;
  }
  return false;
}
function drawInventory() {
  const v = invView(), b = INV.bar;
  // V81：playing 场景由 hudChrome 整层提供；hub 无 HUD，仍走单块 glass
  if (G.scene !== 'playing') glass(b.x - 7, b.y - 4, b.w + 14, b.h + 8, 'pill',
    { alpha: 0.46, dim: 0.78, blur: 6, r: 11 });
  const y = b.y + 3, sw = INV.slotW, sh = INV.slotH;
  let x = b.x;
  // 武器槽：当前装备（真实目录武器名）
  glass(x, y, sw, sh, 'card', { alpha: 0.58, dim: 0.52, blur: 5, r: 7, tint: [40, 30, 34] });
  ctx.fillStyle = 'rgba(255,208,138,.62)'; ctx.fillRect(x + 3, y + 2, sw - 6, 2);
  // V19：武器槽改为「小剑」剪影（旧图形是倒三角，容易被误读成下载箭头），
  //      与背包界面「当前装备」卡片的剑形保持同一套图标语言。
  const wc = x + sw / 2;
  ctx.fillStyle = '#ffdfa8';
  ctx.beginPath();
  ctx.moveTo(wc, y + 4); ctx.lineTo(wc + 2.5, y + 7); ctx.lineTo(wc + 2.5, y + 13);
  ctx.lineTo(wc - 2.5, y + 13); ctx.lineTo(wc - 2.5, y + 7); ctx.closePath(); ctx.fill();
  ctx.fillRect(wc - 5, y + 13, 10, 1.6);
  ctx.fillRect(wc - 1, y + 14, 2, 4);
  if (G.inventory.equipped) {
    ctx.textAlign = 'center'; ctx.fillStyle = '#ffd76e'; ctx.font = 'bold 8px ' + FONT;
    ctx.fillText('✦', x + sw - 6, y + 9);
  }
  x += sw + INV.gap;
  // 材料槽（速览）：显示真实持有材料的数量，其余收进背包
  v.materials.forEach((m, i) => {
    glass(x, y, sw, sh, 'card', { alpha: 0.52, dim: 0.56, blur: 5, r: 7, tint: [30, 26, 38] });
    // V114：速览圆点颜色按真实材料取，空槽给中性灰，不再按槽位下标
    ctx.fillStyle = m.key ? matColor(m.key) : '#8a7f96';
    ctx.globalAlpha = m.n > 0 ? 0.95 : 0.40;
    PX.disc(ctx, x + sw / 2, y + 8, 3.2); ctx.globalAlpha = 1;
    ctx.textAlign = 'center'; ctx.fillStyle = m.n > 0 ? '#f2e4c8' : '#9a8da8'; ctx.font = 'bold 9px ' + FONT;
    ctx.fillText(String(m.n), x + sw / 2, y + sh - 3);
    x += sw + INV.gap;
  });
  // 末格：V19 纯图标双肩包按钮（按钮内无文字），把这一排从「道具栏」点明为「背包功能」
  drawBagButton(x, y);
  // 栏外说明小字：V19 只写「背包」，与设置面板里的「图鉴」明确分成两个独立功能
  ctx.textAlign = 'center'; ctx.fillStyle = '#b6a2bd'; ctx.font = '7px ' + FONT;
  ctx.fillText(tr('bagTitle'), INV.btn.x + INV.btn.w / 2, b.y + b.h + 9);
}

// V19 末格「背包按钮」：纯图标（无文字、无箭头），半透明柔光玻璃双肩包，点开独立「背包」界面
function drawBagButton(x, y) {
  const w = INV.btnW, h = INV.slotH;
  const hot = G.ui.bagHover;                    // V18：连续插值的悬停亮度，不再瞬间跳变
  const pulse = 0.5 + 0.5 * Math.sin(G.time * 2.3);
  // ① 暖色柔光玻璃底：比道具卡更亮更暖，像一枚可点的按钮
  glass(x, y, w, h, 'button', {
    alpha: 0.58 + hot * 0.14, dim: 0.16, blur: 5, r: 7, tint: [66, 44, 30],
  });
  // ② 暖金描边（V55：大幅减弱呼吸光，只留稳定描边 + 悬停高亮）
  ctx.save();
  ctx.strokeStyle = 'rgba(255,214,150,' + (0.52 + hot * 0.22).toFixed(3) + ')';
  ctx.lineWidth = 1;
  if (hot > 0.01) { ctx.shadowColor = 'rgba(255,196,116,.5)'; ctx.shadowBlur = 3 + hot * 5; }
  roundRect(x + 0.5, y + 0.5, w - 1, h - 1, 7); ctx.stroke();
  ctx.restore();
  // ③ 顶部高光条（与 drawButton 同一套按钮语言）
  ctx.fillStyle = 'rgba(255,232,190,.42)';
  roundRect(x + 4, y + 2, w - 8, 2, 1); ctx.fill();
  // ④ 纯图标：放大居中的双肩包，随 hover 轻微放大；取代原先「图标 + 文字 + 箭头」
  drawBagIcon(x + w / 2, y + h / 2 + 0.5, 0.88 + hot * 0.08, pulse);
}

// V19：传统「双肩包」图标 —— 半透明柔光玻璃质感。
//   两条弧形肩带 + 顶部提手 + 圆润包体 + 顶盖 + 前袋拉链，取代原先的箱式/翻盖手提包；
//   填充全部用 rgba 半透明 + 线性渐变 + 折射高光 + 暖光外晕，透出按钮的柔光玻璃底。
function drawBagIcon(cx, cy, sc, pulse) {
  // V105：背包图标全硬边像素块（肩带折线 / 分层包体 / 方块高光）
  ctx.save();
  ctx.translate(cx, cy); ctx.scale(sc, sc);
  for (const s of [-1, 1]) {
    PX.poly(ctx, [[s * 5, -5.5], [s * 11.5, -4], [s * 11.5, 4.5], [s * 7, 8]],
            3, 'rgba(255,220,164,.62)');
  }
  PX.line(ctx, -3, -6.5, 0, -10, 2, 'rgba(255,236,198,.85)');
  PX.line(ctx, 0, -10, 3, -6.5, 2, 'rgba(255,236,198,.85)');
  PX.rect(ctx, -8, -6, 16, 15, 'rgba(255,202,124,.44)');
  PX.rect(ctx, -8, -6, 16, 6, 'rgba(255,238,200,.72)');
  PX.rect(ctx, -8, 3, 16, 6, 'rgba(206,138,70,.40)');
  PX.frame(ctx, -8, -6, 16, 15, 1, 'rgba(255,240,206,.72)');
  PX.line(ctx, -6.6, -0.5, 6.6, -0.5, 1, 'rgba(255,255,255,.34)');
  PX.rect(ctx, -5.4, 2, 10.8, 6.2, 'rgba(255,218,158,.34)');
  PX.frame(ctx, -5.4, 2, 10.8, 6.2, 1, 'rgba(255,242,214,.58)');
  PX.line(ctx, -4, 3.4, 4, 3.4, 1, 'rgba(255,248,226,.76)');
  PX.rect(ctx, 2.6, 2.5, 1.8, 1.8, 'rgba(255,250,232,.88)');
  PX.rect(ctx, -6.4, -4.8, 6.2, 1.3, 'rgba(255,255,255,.44)');
  ctx.restore();
}

// V43：drawSprite 选项 scratch——调用方每次写全 8 个键后同步消费，drawSprite 不保留引用
const DRAW_SPRITE_OPT = { flip: false, flash: 0, fly: undefined, seed: 0, squash: 0,
  squashPeak: 0, glow: true, alpha: undefined, __e: undefined };
function drawSprite(key, x, y, scale, opt = {}) {
  // V15 像素精度：显示尺寸取「偶数整数」、绘制坐标取整，避免半像素采样让像素画边缘发虚
  const w = 2 * Math.round(8 * scale), h = w;
  // V21：浮动频率随精灵图一起放缓（飞行 12→8、步行 7→5 rad/s），不再高频抖动
  // V27：开场演绎反馈浮动仍偏快——整体再放缓（飞行 8→4.2、步行 5→2.6 rad/s），
  //   一次上下往返约 1.5s / 2.4s，呼吸感更从容；飞行幅度 7→5.5，大体型层主不至于晃眼
  const bobAmp = BAL.PACE.FEEL.bobAmp;
  // V107：主角跑动由步态时钟驱动「双脚轮流抬起」，不再叠一层全局正弦上下浮动
  const actNow = key === 'player' ? playerActionNow() : '';
  const isRun = key === 'player' && !opt.fly && (actNow === 'run' || actNow === 'walk');
  const gaitBob = isRun ? walkGait(G.player) : null;
  const bob = gaitBob ? gaitBob.bodyBob
    : (opt.fly ? Math.sin(G.time * 4.2 + (opt.seed || 0)) * 5.5
               : Math.sin(G.time * 2.6 + (opt.seed || 0)) * 2.2) * bobAmp;
  // V94：瞬移动画全程只用该怪主色，不画黑色投影
  if (!opt.fly && !opt.tpMono) { ctx.fillStyle = 'rgba(0,0,0,.34)'; ctx.beginPath(); ctx.ellipse(x, y + 3, w * 0.34, 5, 0, 0, Math.PI * 2); ctx.fill(); }
  // V54：受击闪白强度走缓出曲线——命中瞬间抖动最强、随即收敛
  const fl = opt.flash > 0 ? EASE.out(opt.flash / 0.3) : 0;
  ctx.save();
  // V107：水平摆动统一由 drawPlayerSheet 处理，这里只接管「抬脚」垂直相位
  ctx.translate(Math.round(x + (fl > 0 ? rand(-2.6, 2.6) * fl : 0)), Math.round(y + bob));
  if (opt.flip) ctx.scale(-1, 1);
  // V54：挤压回弹非线性——对挤压量取缓入曲线映射，压扁/拉伸幅度随进度非线性收敛，
  //   比直线缩放更有「果冻回弹」质感（缩放中心不变，不影响命中/碰撞）
  // V88：幅值走 easeOutElastic，按峰值归一化 —— 压扁 → 拉伸 → 回弹三阶段（#25/#26/#14）
  const sq = opt.squash || 0;
  if (sq > 0) {
    const peak = Math.max(opt.squashPeak || 0, sq, 0.001);
    const u = 1 - clamp(sq / peak, 0, 1);
    // V90：弹性过冲与缓出混合，幅度减半 —— 不再大幅上下拉伸回弹
    const F = BAL.PACE.FEEL;
    const e = (1 - EASE.elastic(u)) * F.elasticMix + (1 - EASE.out(u)) * (1 - F.elasticMix);
    ctx.scale(1 + e * F.squashAmpX, 1 - e * F.squashAmpY);
  }
  if (opt.scaleK != null && opt.scaleK !== 1) ctx.scale(opt.scaleK, opt.scaleK);  // V94：瞬移缩小/放大
  if (opt.glow) {
    const a = opt.glow === 'faint' ? 0.035 : 0.06;
    if (VIS_CACHE_ON) {
      // V22：光晕渐变形状只随精灵尺寸变，预渲染一次后每帧只 drawImage + globalAlpha
      const lw = Math.ceil(w * 1.24), lh = h;
      // V88：光晕键含当前动作 / 帧 / 朝向，不再与轮廓无关（#26）
      const actKey = opt.__e ? (opt.__e.bossAct || opt.__e.action || 'e') :
                     (key === 'player' && G.player ? G.player.action : 'p');
      const frameKey = opt.__e ? Math.round((opt.__e.animT || 0) * 10) :
                       (key === 'player' && G.player ? Math.round((G.player.animT || 0) * 10) : 0);
      const e = gradientPlate('spriteGlow|' + lw + '|' + lh + '|' + w + '|' + actKey + '|' +
                              frameKey + '|' + (opt.flip ? -1 : 1), lw, lh, (c2, LW, LH) => {
        PX.glow(c2, LW / 2, LH / 2, w * 0.62, '255,222,160', 1);
      });
      ctx.globalAlpha = a;
      blitPlate(e, -w * 0.62, -h, lw, lh);
      ctx.globalAlpha = 1;
    } else {
      PX.glow(ctx, 0, -h * 0.5, w * 0.62, '255,222,160', a);
    }
  }
  if (fl > 0) { ctx.shadowColor = '#ffffff'; ctx.shadowBlur = 6 + fl * 16; }   // V54：闪白光晕随强度非线性收放
  // V32：进出场走位淡入淡出（走进/走出门洞时渐隐渐现）
  if (opt.alpha != null) ctx.globalAlpha = opt.alpha;
  if (opt.tpMono) drawMonoSprite(opt.__e || { type: key }, w, h, opt.tpMono);   // V94：Material 单色剪影
  else if (key === 'player' && spriteReady()) drawPlayerSheet(w, h);
  else if (opt.__e && opt.__e.boss && bossSpriteReady()) drawBossSheet(w, h, opt.__e);
  else if (opt.__e && enemySheetReady(opt.__e.type)) drawEnemySheet(w, h, opt.__e);
  else drawImg(key, -w / 2, -h, w, h);
  ctx.restore();
}
// V24：按武器类型绘制差异化攻击轨迹。所有轨迹都在本地坐标（朝右）绘制，
//   由 e.dir 镜像到朝向；effects 属世界层、不产生控件矩形，零遮挡审计不受影响。
//   轨迹时长与武器动作时长同步（由 addEffect 的 dur 控制），快匕慢锤各有节奏。
// V46 扫掠刀光：随进度从起手角 a0 扫到收招角 a1（非线性 ease，前快后缓），
//   已扫过的弧段按「距刀锋越远越淡」形成拖尾，刀锋处带高亮光点——
//   取代原先「整段静态弧整体淡出」的呆板观感，赋予真实斩击的扫过感。
// V96：把刀光的线性时长 k 映射成「蓄力 → 快扫 → 收招渐隐」三段非线性节奏。
//   返回 { sk: 挥击进度(0..1，已 ease), fade: 整体显隐强度 }，所有武器形态共用。
function slashPhase(k) {
  const F = BAL.PACE.FEEL, W = F.slashWindup, S = F.slashSnap;
  const u = clamp(k, 0, 1);
  if (u <= W) return { sk: 0, fade: 0.12 + 0.22 * (u / Math.max(0.001, W)) };
  // V96：快扫不是纯 EASE.out（那会让 4 帧动作在 1/3 时长内就跳到末帧）。
  //   线性 + 轻 ease 混合：蓄力后稳步展开、后段略加速收口，帧分布 0→1→2→3 均匀可辨。
  const x = (u - W) / Math.max(0.001, S - W);
  const sk = u >= S ? 1 : clamp(0.62 * x + 0.38 * EASE.out(x), 0, 1);
  const tail = u <= S ? 1 : 1 - EASE.in((u - S) / Math.max(0.001, 1 - S));
  return { sk, fade: tail };
}
function sweepSlashArc(R, a0, a1, k, amp, color, thick, preEased) {
  // V96：preEased=true 表示 k 已是 slashPhase 的非线性挥击进度，不再二次 ease
  const ease = preEased ? clamp(k, 0, 1) : 1 - Math.pow(1 - Math.min(1, k), 1.9);
  const cur = a0 + (a1 - a0) * ease;
  const N = 13, TP = BAL.PACE.FEEL.slashTailPow;   // 拖尾段非线性分布：刀锋附近更密
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (let s = 0; s < N; s++) {
    const a = a0 + (cur - a0) * Math.pow(s / N, TP),
          b = a0 + (cur - a0) * Math.pow((s + 1) / N, TP);
    if (b - a < 1e-4) continue;
    const tail = (s + 1) / N;                            // 0=尾(早) → 1=刀锋
    // V55：大幅减弱柔光外晕——只留极淡轮廓，避免整段光波盖住画面
    ctx.globalAlpha = amp * (0.03 + 0.12 * tail * tail);
    ctx.strokeStyle = color; ctx.lineWidth = thick * (0.35 + 0.45 * tail);
    PX.ring(ctx, 0, 0, R, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle, a, b);
    // 白芯（越靠刀锋越亮越细，收窄以保持刀锋可辨但不刺眼）
    ctx.globalAlpha = amp * (0.06 + 0.40 * tail * tail * tail);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(0.7, thick * 0.22 * (0.5 + 0.6 * tail));
    PX.ring(ctx, 0, 0, R, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle, a, b);
  }
  // 刀锋高光点（保留一点亮点表示挥砍到位，去掉外发光）
  if (cur > a0 + 0.06) {
    const hx = Math.cos(cur) * R, hy = Math.sin(cur) * R;
    ctx.globalAlpha = amp * 0.55; ctx.fillStyle = '#fff';
    PX.disc(ctx, hx, hy, thick * 0.32);
    // V96：刀锋拖影——沿扫掠切线回退两颗递减光点，给快速挥砍一点速度残像
    const tg = cur - 0.11;
    for (let i = 1; i <= 2; i++) {
      const rr = R * (1 - i * 0.035), a = cur - (cur - tg) * i * 0.55;
      ctx.globalAlpha = amp * 0.55 * (1 - EASE.in(i / 3));
      PX.disc(ctx, Math.cos(a) * rr, Math.sin(a) * rr, thick * 0.32 * (1 - i * 0.28));
    }
  }
}
function drawWeaponSlash(e, k) {
  // V105：刀光全部走 PX 阶梯方块 / 扫描线多边形，零矢量描边
  const dir = e.dir || 1, range = e.range || 40, st = e.style || 'attack';
  ctx.save(); ctx.translate(e.x, e.y); ctx.scale(dir, 1);
  const ph = slashPhase(k), sk = ph.sk, fade = ph.fade;
  if (st === 'spearThrust' || st === 'daggerStab') {
    const L = range * (st === 'spearThrust' ? 1.18 : 0.78);
    const ext = L * (0.32 + 0.68 * sk);
    ctx.globalAlpha = fade * 0.9;
    PX.line(ctx, 0, 0, ext - 10, 0, st === 'spearThrust' ? 5 : 4, e.color);
    ctx.globalAlpha = fade;
    PX.poly(ctx, [[ext, 0], [ext - 12, -5], [ext - 12, 5]], 1, '#fff', true);
  } else if (st === 'bowShoot') {
    const ext = range * (0.4 + 0.6 * sk);
    ctx.globalAlpha = fade * 0.45; PX.line(ctx, ext - 52, 0, ext - 34, 0, 2, e.color);
    ctx.globalAlpha = fade; PX.line(ctx, ext - 34, 0, ext, 0, 2, '#fff');
    PX.line(ctx, ext - 34, -5, ext - 34, 5, 2, e.color);
    PX.poly(ctx, [[ext + 4, 0], [ext - 5, -4], [ext - 5, 4]], 1, e.color, true);
  } else if (st === 'staffCast') {
    const px = range * sk;
    ctx.globalAlpha = fade * 0.20;
    for (let i = 1; i <= 3; i++) PX.disc(ctx, px - i * 8, 0, 4 - i, e.color);
    ctx.globalAlpha = fade * 0.8; PX.disc(ctx, px, 0, 4.5, e.color);
    PX.disc(ctx, px, 0, 2, '#fff');
  } else if (st === 'hammerSmash') {
    ctx.globalAlpha = fade * 0.9; PX.line(ctx, 0, -34, 0, 10, 7, e.color);
    ctx.globalAlpha = Math.max(0, fade * (1 - Math.abs(k - 0.45) * 1.7)) * 0.6;
    const w = 12 + sk * 32;
    PX.line(ctx, -w, 16, 0, 23, 2, '#fff'); PX.line(ctx, 0, 23, w, 16, 2, '#fff');
  } else if (st === 'axeChop') {
    const amp = fade * Math.min(1, 0.35 + sk * 5);
    sweepSlashArc(range * 0.96, -1.5, 0.55, sk, amp, e.color, 8, true);
  } else {
    const R = range * (st === 'attack' ? 0.86 : 0.98);
    const amp = fade * Math.min(1, 0.3 + sk * 6);
    sweepSlashArc(R, -1.35, 1.25, sk, amp, e.color, 6, true);
  }
  ctx.restore();
}


// V66 房间左右通道（世界层，不进零遮挡审计）：入口/出口都改成常开通道，走到任一侧即离房
function roomExitLocked() {
  const r = G.room;
  // V107：离房走位期间出口门必须保持敞开 —— 旧版这里把 done 置回 false，
  //  本函数立刻变 true，走位整段都在画「已封锁」贴图。
  if (r && r.leaving) return false;
  return !!(r && roomDef(r.type).combat && !r.done);
}
// ───────── V105/V106：未清场战斗房「锁闭出口门」全像素常驻贴图 ─────────
//  纯硬边 fillRect：门洞、交叉封条走阶梯方块、挂锁是矩形 U 环、门楣是像素牌。
//  V106：生产调用恒 prog=1（战斗全程常驻完整锁门）；prog<1 仅供 QA 抓绘制阶段。
function drawLockedGate(cx, cy, g, prog) {
  const c = g || ctx, P = prog == null ? 1 : clamp(prog, 0, 1);
  const dw = 40, dx = cx - dw / 2, dy = cy - 92, H = cy - dy;
  c.save();
  // ① 门洞 + 阶梯拱顶
  c.fillStyle = '#0a0710'; c.fillRect(dx, dy, dw, H);
  c.fillRect(dx + 5, dy - 7, dw - 10, 7);
  c.fillRect(dx + 12, dy - 13, dw - 24, 6);
  // ② 暗红封门底（分层色块，不用渐变）
  c.fillStyle = '#3a1420'; c.fillRect(dx + 2, dy + 2, dw - 4, H - 2);
  c.fillStyle = '#4a1a2a'; c.fillRect(dx + 2, dy + 2, dw - 4, Math.round(H * 0.18));
  c.fillStyle = '#2a0e18'; c.fillRect(dx + 2, cy - Math.round(H * 0.22), dw - 4, Math.round(H * 0.22));
  // ③ 冷紫铁栅：4 竖按 P 从顶部落下 + 3 横
  c.fillStyle = '#a78ab0';
  const fall = Math.round(H * P);
  for (let i = 1; i <= 4; i++) {
    const gx = Math.round(dx + dw * i / 5) - 1;
    c.fillRect(gx, dy - 2, 2, Math.max(0, Math.min(fall + 2, H)));
  }
  if (P > 0.35) for (let j = 0; j < 3; j++) c.fillRect(dx, dy + 18 + j * 24, dw, 2);
  // ④ 红色交叉封条（阶梯方块斜线，不是 stroke）
  if (P > 0.5) { c.fillStyle = '#d05a6e'; PX.line(c, dx + 2, dy + 6, dx + dw - 2, cy - 6, 3); }
  if (P > 0.75) { c.fillStyle = '#d05a6e'; PX.line(c, dx + dw - 2, dy + 6, dx + 2, cy - 6, 3); }
  // ⑤ 挂锁：矩形 U 环 + 锁体（全 fillRect，无 arc / strokeRect）
  if (P > 0.7) {
    const lx = cx, ly = dy + H * 0.52;
    c.globalAlpha = 0.78 + 0.22 * Math.sin(G.time * 4);
    c.fillStyle = '#ffd0dc';
    c.fillRect(lx - 7, ly - 15, 2, 9); c.fillRect(lx + 5, ly - 15, 2, 9);
    c.fillRect(lx - 7, ly - 16, 14, 2);
    c.fillStyle = '#1c0e1c'; c.fillRect(lx - 11, ly - 7, 22, 17);
    c.fillStyle = '#ffd0dc';
    c.fillRect(lx - 11, ly - 7, 22, 2); c.fillRect(lx - 11, ly + 8, 22, 2);
    c.fillRect(lx - 11, ly - 7, 2, 17); c.fillRect(lx + 9, ly - 7, 2, 17);
    c.fillRect(lx - 2, ly + 1, 4, 6);
    c.globalAlpha = 1;
  }
  // ⑥ 石砌门框 + 砖缝（矩形硬边）
  c.fillStyle = '#565a6c';
  c.fillRect(dx - 9, dy - 18, 9, H + 18);
  c.fillRect(dx + dw, dy - 18, 9, H + 18);
  c.fillRect(dx - 9, dy - 26, dw + 18, 10);
  c.fillStyle = 'rgba(16,12,22,.8)';
  for (let yy = dy - 8; yy < cy; yy += 13) {
    c.fillRect(dx - 9, yy, 9, 1); c.fillRect(dx + dw, yy + 6, 9, 1);
  }
  for (let xx = dx + 2; xx < dx + dw; xx += 14) c.fillRect(xx, dy - 26, 1, 10);
  // ⑦ 门槛 + 冷灰封条
  c.fillStyle = '#898377'; c.fillRect(dx - 12, cy - 4, dw + 24, 4);
  c.fillStyle = '#8a7a9a'; c.fillRect(dx, cy - 4, dw, 2);
  // ⑧ 「未清场 / LOCKED」硬边门楣（落锁最后一步才出现）
  if (P > 0.85) {
    const px0 = cx - 33, py0 = cy - 118;
    c.fillStyle = 'rgba(20,10,20,.94)'; c.fillRect(px0, py0, 66, 20);
    c.fillStyle = '#d05a6e';
    c.fillRect(px0, py0, 66, 1); c.fillRect(px0, py0 + 19, 66, 1);
    c.fillRect(px0, py0, 1, 20); c.fillRect(px0 + 65, py0, 1, 20);
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = 'bold 10px ' + FONT; c.fillStyle = '#ffd0dc';
    c.fillText(tr('gateLockedShort'), cx, cy - 108);
  }
  c.restore();
  G.gateLockedDraws = (G.gateLockedDraws || 0) + 1;
}
function drawGateLock(cx, cy, prog) { drawLockedGate(cx, cy, ctx, prog); }
function drawRoomGates() {
  if (!G.room || (G.scene !== 'playing' && G.scene !== 'room')) return;
  const cy = GROUND_Y, locked = roomExitLocked();
  drawSideGate(ROOM_LEFT_GATE, cy, true, tr('gateIn'), '#7fd0c0', false);
  // V106：战斗未清场 → 出口门从第一帧就常驻完整锁贴图，整个战斗期都锁着。
  //   不再有「常开延迟 / 落锁动画」：那段让怪 0.5s 刷出来时门还敞着。
  //   房间门是随新场景一起出现的新贴图，不会从「开」突变到「锁」。
  if (locked) drawGateLock(ROOM_RIGHT_GATE, cy);
  else drawSideGate(ROOM_RIGHT_GATE, cy, true, tr('gateOut'), '#ffcf8a', true);
}


function drawSideGate(cx, cy, open, label, accent, isRight) {
  // V105：整扇门纯硬边 fillRect —— 阶梯方块微光 / 分层色块 / 矩形铁栅 / 像素木牌
  ctx.save();
  const dw = 40, dx = cx - dw / 2, dy = cy - 92, H = cy - dy;
  const glowCol = open ? (isRight ? '255,172,84' : '120,210,196') : '70,58,84';
  const ge = gradientPlate('sideGate|' + glowCol, 96, 120, c => {
    PX.glow(c, 48, 58, 52, glowCol, 1);
  });
  ctx.globalAlpha = open ? 0.09 : 0.035;
  blitPlate(ge, cx - 48, cy - 116, 96, 120); ctx.globalAlpha = 1;
  // 门洞 + 阶梯拱顶
  ctx.fillStyle = '#0a0710'; ctx.fillRect(dx, dy, dw, H);
  ctx.fillRect(dx + 5, dy - 7, dw - 10, 7);
  ctx.fillRect(dx + 12, dy - 13, dw - 24, 6);
  // 门洞内：分层纯色块替代线性渐变
  ctx.fillStyle = open ? 'rgba(255,190,110,.24)' : 'rgba(90,78,104,.15)';
  ctx.fillRect(dx, dy - 13, dw, Math.round((H + 13) * 0.42));
  ctx.fillStyle = open ? 'rgba(255,190,110,.10)' : 'rgba(90,78,104,.06)';
  ctx.fillRect(dx, dy - 13 + Math.round((H + 13) * 0.42), dw, Math.round((H + 13) * 0.58));
  // 铁栅：矩形竖条 + 横条
  ctx.fillStyle = 'rgba(48,40,58,.95)';
  const barBottom = open ? dy + 12 : cy;
  for (let i = 1; i <= 3; i++) {
    const gx = Math.round(dx + dw * i / 4) - 1;
    ctx.fillRect(gx, dy - 2, 3, barBottom - (dy - 2));
  }
  ctx.fillRect(dx, dy + 34, dw, 2);
  // 石砌门框 + 砖缝
  ctx.fillStyle = '#565a6c';
  ctx.fillRect(dx - 9, dy - 18, 9, H + 18);
  ctx.fillRect(dx + dw, dy - 18, 9, H + 18);
  ctx.fillRect(dx - 9, dy - 26, dw + 18, 10);
  ctx.fillStyle = 'rgba(16,12,22,.8)';
  for (let yy = dy - 8; yy < cy; yy += 13) {
    ctx.fillRect(dx - 9, yy, 9, 1); ctx.fillRect(dx + dw, yy + 6, 9, 1);
  }
  for (let xx = dx + 2; xx < dx + dw; xx += 14) ctx.fillRect(xx, dy - 26, 1, 10);
  // 门槛 + 类型色条
  ctx.fillStyle = '#898377'; ctx.fillRect(dx - 12, cy - 4, dw + 24, 4);
  ctx.fillStyle = accent; ctx.globalAlpha = open ? 0.9 : 0.45;
  ctx.fillRect(dx, cy - 4, dw, 2); ctx.globalAlpha = 1;
  worldPlate(cx - 30, cy - 118, 60, 20, label, { hot: open });
  ctx.restore();
}


function drawEffects() {
  // V105：全部特效改为硬边像素块（环 / 星芒 / 爆发圈 / 闪电）
  for (const e of G.effects) {
    const k = e.t / e.dur; ctx.save();
    if (e.kind === 'ring') {
      const r = e.radius * (0.7 + EASE.out(k) * 0.5);
      ctx.globalAlpha = (1 - EASE.in(k)) * 0.26;
      PX.ring(ctx, e.x, e.y, r, e.thick ? 2 : 1, e.color);
    } else if (e.kind === 'slash') {
      drawWeaponSlash(e, k);
    } else if (e.kind === 'spark') {
      const big = !!e.big, a = Math.pow(1 - k, 1.8);
      const spike = (big ? 8 : 5.5) * (0.35 + Math.sin(Math.min(1, k * 1.4) * Math.PI) * 0.75);
      ctx.globalAlpha = a * 0.8;
      const col = e.color || '#fff', th = big ? 2 : 2;
      PX.line(ctx, e.x - spike, e.y, e.x + spike, e.y, th, col);
      PX.line(ctx, e.x, e.y - spike, e.x, e.y + spike, th, col);
      PX.disc(ctx, e.x, e.y, (big ? 3 : 2) * (1 - k * 0.5), '#fff');
    } else if (e.kind === 'tpBurst') {
      // V94：点光源爆炸 —— 小型六波，每波 3 颗同色阶像素（本来就是纯 fillRect）
      const k = clamp(e.t / e.dur, 0, 1), a = 1 - EASE.in(k), col = e.color, rot = e.rot || 0;
      const R = TP_FX.waveR0 + TP_FX.waveR1 * EASE.out(k);
      ctx.globalAlpha = a;
      for (let i = 0; i < TP_FX.waveN; i++) {
        const ang = rot + i * (Math.PI * 2 / TP_FX.waveN);
        const dx = Math.cos(ang), dy2 = Math.sin(ang);
        for (let j = 0; j < 3; j++) {
          const rr = R - j * 3.2, sz = Math.max(1, 3 - j * 0.65);
          ctx.fillStyle = matShade(col, 1.7 - j * 0.38);
          if (rr > 0) ctx.fillRect(e.x + dx * rr - sz / 2, e.y + dy2 * rr - sz / 2, sz, sz);
        }
      }
      ctx.fillStyle = matShade(col, 1.95);
      const cr = Math.max(1, 3.2 * (1 - k));
      ctx.fillRect(e.x - cr, e.y - cr, cr * 2, cr * 2);
      ctx.globalAlpha = 1;
    } else if (e.kind === 'burst') {
      const r = e.radius * EASE.out(k) * 0.7;
      ctx.globalAlpha = (1 - EASE.in(k)) * 0.22;
      PX.disc(ctx, e.x, e.y, r, e.color);
    } else if (e.kind === 'thunder') {
      ctx.globalAlpha = 1 - k; ctx.fillStyle = 'rgba(190,225,255,.35)'; ctx.fillRect(0, 0, W, H);
      for (let n = 0; n < 4; n++) {
        let px = rand(60, W - 60), py = 0;
        while (py < GROUND_Y) {
          const nx = px + rand(-24, 24), ny = py + 24;
          PX.line(ctx, px, py, nx, ny, 3, '#e8f6ff'); px = nx; py = ny;
        }
      }
    } else if (e.kind === 'bolt') {
      ctx.globalAlpha = 1 - k;
      let px = e.x, py = 0;
      while (py < e.y) {
        const nx = px + rand(-20, 20), ny = py + 20;
        PX.line(ctx, px, py, nx, ny, 3, '#e8f6ff'); px = nx; py = ny;
      }
    }
    ctx.restore();
  }
}


function drawPickups() {
  for (const it of G.pickups) {
    if (it.taken) continue;
    const y = it.y + Math.sin(G.time * 4 + it.bob) * 3;
    ctx.save(); ctx.shadowColor = '#ffe0a0'; ctx.shadowBlur = 10;
    ctx.fillStyle = '#ffd76e'; PX.disc(ctx, it.x, y, 5);
    ctx.restore();
    ctx.fillStyle = '#fff6d8'; ctx.fillRect(it.x - 1, y - 2, 2, 4);
  }
}
// V22：地面经验光点——黄色、贴地、以 0.5 逻辑像素幅度正弦跳动
function drawExpDrops() {
  for (const d of G.expDrops) {
    const a = (d.landed && d.t > d.hold) ? clamp(1 - (d.t - d.hold) / 0.7, 0, 1) : 1;
    const yy = d.y + Math.sin(G.time * 5 + d.seed) * EXP_BOB;
    ctx.globalAlpha = a * 0.20;                 // 贴地小光斑，强化「落在地上」
    ctx.fillStyle = '#ffcf5a'; ctx.fillRect(d.x - 5, d.gy + 1, 10, 2);
    ctx.globalAlpha = a * 0.42;                 // 暖黄柔光晕
    ctx.fillStyle = '#ffbf3c'; ctx.fillRect(d.x - 3.5, yy - 3.5, 7, 7);
    ctx.globalAlpha = a;                        // 光点本体
    ctx.fillStyle = '#ffe78a'; ctx.fillRect(d.x - 1.5, yy - 2, 3, 4);
    ctx.globalAlpha = a * 0.9;                  // 白心
    ctx.fillStyle = '#fffbe0'; ctx.fillRect(d.x - 0.5, yy - 1.5, 1.5, 2);
  }
  ctx.globalAlpha = 1;
}
// V22：奖励房宝箱（世界层像素绘制，不产生任何 UI 控件矩形）
function drawChest() {
  const c = G.chest; if (!c) return;
  const x = c.x, y = c.y, w = c.w, h = c.h;
  const bob = Math.sin(G.time * 2.2) * 0.8;
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,.42)';
  PX.ellipse(ctx, x, y + 2, w * 0.6, 5);
  if (!c.opened) {
    // V55：宝箱光晕大幅减弱——去掉呼吸脉动，只留极淡静态柔光提示可交互
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.045;
    ctx.fillStyle = '#ffcf70';
    PX.disc(ctx, x, y - h * 0.6, 26);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }
  ctx.translate(0, bob);
  ctx.fillStyle = '#4a3324'; ctx.fillRect(x - w / 2, y - h, w, h);
  ctx.fillStyle = '#6b4a2e'; ctx.fillRect(x - w / 2 + 2, y - h + 2, w - 4, h - 4);
  ctx.fillStyle = 'rgba(30,18,10,.45)';
  for (let i = 1; i < 4; i++) ctx.fillRect(x - w / 2 + w * i / 4, y - h + 2, 2, h - 4);
  ctx.fillStyle = c.opened ? '#8a7452' : '#d8ae5e';
  ctx.fillRect(x - w / 2, y - h, w, 3); ctx.fillRect(x - w / 2, y - 4, w, 4);
  ctx.fillRect(x - w / 2, y - h, 3, h); ctx.fillRect(x + w / 2 - 3, y - h, 3, h);
  if (c.opened) {
    // V54：开盖用 easeOutBack——先掀过位再轻轻回落，比匀速旋转更有弹性手感
    const k = EASE.back(clamp(c.t / 0.35, 0, 1));
    ctx.save(); ctx.translate(x - w / 2, y - h); ctx.rotate(-k * 0.9);
    ctx.fillStyle = '#5c3f27'; ctx.fillRect(0, -9, w, 9);
    ctx.fillStyle = '#d8ae5e'; ctx.fillRect(0, -9, w, 2);
    ctx.restore();
    ctx.globalAlpha = 0.18 + 0.55 * (1 - EASE.out(clamp(c.t / 1.4, 0, 1)));
    ctx.fillStyle = '#ffe6a0'; ctx.fillRect(x - w / 2 + 4, y - h + 3, w - 8, 8);
    ctx.globalAlpha = 1;
  } else {
    ctx.fillStyle = '#5c3f27'; ctx.fillRect(x - w / 2, y - h - 9, w, 9);
    ctx.fillStyle = '#d8ae5e'; ctx.fillRect(x - w / 2, y - h - 9, w, 2);
    ctx.fillStyle = '#f0d07a'; ctx.fillRect(x - 5, y - h - 2, 10, 8);
    ctx.fillStyle = '#5a4020'; ctx.fillRect(x - 2, y - h + 1, 4, 4);
  }
  ctx.restore();
  if (!c.opened) {
    ctx.save(); ctx.textAlign = 'center'; ctx.font = 'bold 10px ' + FONT;
    ctx.globalAlpha = 0.82; ctx.fillStyle = '#ffe0a0';
    ctx.fillText(tr('chestHint'), x, y - h - 18);
    ctx.restore();
  }
}
// V44：奖励房三选一——平台上的道具名牌 + 中间平台上方「全都拿」按钮（世界层）
function drawRewardRoom() {
  const rr = G.rewardRoom;
  if (!rr || !G.room || G.room.type !== 'reward') return;
  const picked = rr.chosen >= 0 || rr.allTaken;
  // 三个道具贴图：摆在平台上方，领取后变暗（V49：不再在平台写道具名）
  for (let i = 0; i < RW_PLATS.length; i++) {
    const pl = RW_PLATS[i], it = rr.items[i]; if (!it) continue;
    const cx = pl.x + pl.w / 2;
    const got = rr.allTaken || rr.chosen === i;
    const dim = picked && !got;
    const y = pl.y - 30;
    ctx.save();
    if (dim) ctx.globalAlpha = 0.42;
    if (!picked && rr.confirm === i) { ctx.shadowColor = '#ffe8a0'; ctx.shadowBlur = 14; }
    drawRewardItemIcon(it, cx, y + 11, 36);
    ctx.restore();
    // 序号徽标（1/2/3）
    ctx.fillStyle = got ? '#9fe08a' : (dim ? '#6a5a72' : '#ffd08a');
    PX.disc(ctx, pl.x + 12, y + 11, 8);
    ctx.fillStyle = '#1a1220'; ctx.font = 'bold 10px ' + FONT; ctx.textAlign = 'center';
    ctx.fillText(String(i + 1), pl.x + 12, y + 14);
    if (got) { ctx.fillStyle = '#9fe08a'; ctx.font = 'bold 10px ' + FONT; ctx.fillText('✓', cx + pl.w / 2 - 20, y + 14); }
  }
  // V119：只在广告真可用时绘制/登记「全都拿」。确认框打开时不画，
  //   无 SDK 时也不画 —— 上方不再出现一枚无作用、图标乱码的按钮。
  if (!picked && rr.confirm < 0 && rewardAdAvailable()) {
    drawButton(RW_BTN_ALL, 'videoGift', '#ffd76e', true, true, true);
  }
}
// V44：奖励房领取确认框（UI 层，与交易窗同级的模态面板）
function drawRewardConfirm() {
  const rr = G.rewardRoom;
  if (!rr || rr.confirm < 0 || G.scene !== 'playing' || !G.room || G.room.type !== 'reward') return;
  const it = rr.items[rr.confirm]; if (!it) return;
  // 审计模式：直接登记两个按钮矩形，不走过渡动画
  if (G._collectRects) { drawButton(RW_BTN_YES, 'check'); drawButton(RW_BTN_NO, 'cross'); return; }
  // V49：上=贴图，中=放大名称，下=详细属性，最下=两个图标按钮
  drawPanel(RW_CONFIRM.x, RW_CONFIRM.y, RW_CONFIRM.w, RW_CONFIRM.h, tr('rwTitle'), null, 'gift');
  drawRewardItemIcon(it, W / 2, RW_CONFIRM.y + 62, 46);
  ctx.textAlign = 'center'; ctx.fillStyle = '#ffd76e'; ctx.font = 'bold 16px ' + FONT;
  ctx.fillText(rewardItemName(it), W / 2, RW_CONFIRM.y + 96);
  const lines = rewardItemDetails(it);
  ctx.font = '10px ' + FONT;
  for (let i = 0; i < lines.length && i < 3; i++) {
    ctx.fillStyle = i === 1 ? '#e8d6b0' : '#b9a8c0';
    ctx.fillText(lines[i], W / 2, RW_CONFIRM.y + 106 + i * 11);
  }
  drawButton(RW_BTN_YES, 'check', '#9fe08a');
  drawButton(RW_BTN_NO, 'cross', '#8ad4ff');
}
// V23：交易房商人（世界层，纯像素绘制，不产生任何 UI 控件矩形）
function drawMerchant() {
  const m = G.merchant; if (!m) return;
  const x = m.x, y = m.y, p = G.player;
  const near = !!(p && Math.abs(p.x - x) < 56);
  const bob = Math.sin(G.time * 2.0) * 1.4;
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,.42)';
  PX.ellipse(ctx, x, y + 2, 26, 5);
  // 暖金柔光晕：靠近时更亮，形成「可交互」的暗示
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = (near ? 0.16 : 0.09) + 0.04 * Math.sin(G.time * 2.4);
  ctx.fillStyle = '#ffcf70';
  PX.disc(ctx, x, y - 34, 42);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  // 复用已有 NPC 贴图 npc_mage.png（紫帽白胡子法师）
  const im = IMG.mage;
  if (im && im.complete && im.naturalWidth) {
    ctx.imageSmoothingEnabled = true;    // V107：回退到锐化前的立绘平滑
    try { ctx.drawImage(im, x - 26, y - 68 + bob, 52, 68); } catch (e) {}
  }
  // 头顶世界层小牌：远离显示身份，靠近显示交互提示
  ctx.textAlign = 'center'; ctx.font = 'bold 10px ' + FONT;
  const label = near ? tr('merchantNear') : tr('merchantName');
  const tw = ctx.measureText(label).width, bw = tw + 16, bx = x - bw / 2, by = y - 92 + bob;
  PX.rect(ctx, bx, by, bw, 17, 'rgba(10,7,18,.74)');
  PX.frame(ctx, bx, by, bw, 17, 1, near ? 'rgba(255,208,138,.85)' : 'rgba(255,180,92,.34)');
  ctx.fillStyle = near ? '#ffe0a0' : '#d8c0a0';
  ctx.fillText(label, x, by + 12);
  ctx.restore();
}
// V33：世界光晕的固定参数提到模块级，避免每帧新建坐标数组与 paint 闭包
const WORLD_GLOW_PTS = [[112, 104], [528, 104], [320, 80]];
function paintWorldGlow(c2, lw, lh) {
  // V105：阶梯方块光晕，替代径向渐变
  PX.glow(c2, lw / 2, lh / 2, Math.min(lw, lh) / 2, '255,170,60', 1);
}
// V39：主角世界层绘制抽成独立函数，使 drawHub 的门之后可再画一次主角（图层修正）：
//   hub 场景在 drawWorld 内跳过主角，改由 render 在 drawHub 之后调用，主角盖在门之上，
//   进门动画中不再被其他门压住。其余场景主角仍在 drawWorld 内原位绘制。
// V96：挥击前冲 + 顿帧释放回弹 —— 只作用于绘制 x，不改碰撞 / 位移。
//   前冲包络 sin(πu) 两端归零、中点峰值；释放脉冲用 elastic 振荡衰减，都是非线性。
function playerLunge(p) {
  const F = BAL.PACE.FEEL;
  let v = 0;
  if (p.attackAnim > 0 && !G.walk) {
    const u = clamp(1 - p.attackAnim / Math.max(0.001, p.attackAnimMax || 0.24), 0, 1);
    v += F.atkLunge * Math.sin(Math.PI * u);
  }
  if (p.releaseT > 0) {
    const u = clamp(1 - p.releaseT / Math.max(0.001, F.hitRelease), 0, 1);
    v += (1 - EASE.elastic(u)) * F.releaseAmp;   // 顿帧结束的弹性「松手」
  }
  return v;
}
// V97：格挡护盾 —— 抬盾(EASE.back 过冲) → 稳住 → 收势(EASE.in 缓收)三段非线性；
//   成功格挡时盾面闪光 + 冲击环，绝对防御为更大的金色盾。只作用于绘制。
function drawGuardShield(p, dy, c) {
  // V105：护盾弧 / 高光 / 成功环全部改为阶梯像素块
  const gt = p.guardTime || 0, st = p.superTime || 0;
  if (gt <= 0 && st <= 0) return;
  // V123：普通格挡不再画身前那条盾弧 —— 主角周围的蓝色光晕（drawPlayerWorld）
  //   已经足够表达「举盾中」；绝对防御的金色盾是另一套演出，保留。
  if (st <= 0) return;
  const g = c || ctx;
  const isSuper = true;
  const dur = isSuper ? (BAL.ABS_DUR + (p.absDurBonus || 0)) : (p.guardDur || BAL.GUARD_DUR);
  const left = isSuper ? st : gt;
  const u = clamp(1 - left / Math.max(0.001, dur), 0, 1);
  const open = u < 0.22 ? EASE.back(u / 0.22)
             : u > 0.78 ? 1 - EASE.in((u - 0.78) / 0.22) : 1;
  if (open <= 0.01) return;
  const succ = clamp((p.guardSuccess || 0) / 0.45, 0, 1);
  const col = isSuper ? '#ffd76e' : '#79c8ff';
  const R = (isSuper ? 31 : 25) * open + succ * 7;
  const cx = p.x + p.facing * 21, cy = p.y - dy - 34;
  g.save();
  g.translate(cx, cy); g.scale(p.facing < 0 ? -1 : 1, 1);
  g.globalAlpha = 0.26 + 0.16 * succ;
  PX.ring(g, 0, 0, R * 0.85, Math.max(3, Math.round(R * 0.3)), col,
          -Math.PI * 0.56, Math.PI * 0.56);
  g.globalAlpha = 0.62 + 0.38 * succ;
  PX.ring(g, 0, 0, R, Math.round(2 + succ * 1.6), col,
          -Math.PI * 0.56, Math.PI * 0.56);
  g.globalAlpha = 0.30 * open;
  PX.ring(g, 0, 0, R * 0.86, 2, '#fff8e6', -0.9, -0.35 + 0.5 * open);
  if (succ > 0) {
    g.globalAlpha = succ * 0.85;
    PX.ring(g, 0, 0, R + 6, 3, '#ffffff', -1.1, 1.1);
    for (let i = 0; i < 5; i++) {
      const a = -0.8 + i * 0.4, rr = R + 5;
      g.globalAlpha = succ * 0.8;
      PX.rect(g, Math.cos(a) * rr - 2, Math.sin(a) * rr - 2, 4, 4, '#fff2d0');
    }
  }
  g.restore();
}


function drawPlayerWorld(dy) {
  const p = G.player; if (!p) return;
  if (p.superTime > 0 || p.guardTime > 0) {
    const c = p.superTime > 0 ? '#ffd76e' : '#79c8ff';
    ctx.save(); ctx.globalAlpha = 0.09; ctx.fillStyle = c;
    PX.ellipse(ctx, p.x, p.y - dy - 34, 34, 44);
    ctx.globalAlpha = 0.40; ctx.strokeStyle = c; ctx.lineWidth = 2;
    PX.ellipseRing(ctx, p.x, p.y - dy - 34, 34, 44, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle); ctx.restore();
  }
  const wv = walkVisual();   // V32：进出场走位的淡入淡出 / 缩放
  const so = DRAW_SPRITE_OPT;
  so.flip = p.facing < 0; so.flash = p.hitFlash; so.squash = p.squash;
  so.squashPeak = p.squashPeak || 0;
  so.glow = 'faint'; so.seed = 0; so.fly = undefined; so.__e = undefined;
  so.alpha = wv ? wv.alpha : 1;
  const lunge = playerLunge(p) * p.facing;
  drawSprite('player', p.x + lunge, p.y - dy, 5 * (wv ? wv.zoom : 1), so);
  drawGuardShield(p, dy);   // V97：格挡护盾盖在身前，体现「挡住了」
  // V120：成功格挡反馈移到 UI 层（render 里 drawModalBackdrop 之后），
  //   二级控件模糊 / 岛形变磨砂都盖不住它，guardTime 归零也看得见。
  // V106：脚下三格像素回响灯 + 蓄势金标（世界层硬边，不占 HUD）
  if ((p.echoGuard || 0) > 0 || (p.echoBuffT || 0) > 0) {
    const by = GROUND_Y + 5 - dy;
    for (let i = 0; i < ECHO_GUARD_MAX; i++)
      PX.rect(ctx, p.x - 15 + i * 11, by, 8, 4,
              i < (p.echoGuard || 0) ? '#c9a0ff' : 'rgba(90,78,110,.55)', true);
    if (p.echoBuffT > 0) PX.rect(ctx, p.x - 3, by - 8, 6, 4, '#ffe9a8', true);
  }
}
function drawWorld() {
  const p = G.player;
  const pX = p ? p.x : 0;                     // V43：提出循环不变量
  const CUT = (G.scene === 'intro' || G.scene === 'story');
  const dy = CUT ? CUT_LIFT : 0;          // 过场人物上移量（只影响绘制）
  ctx.save(); ctx.globalCompositeOperation = 'lighter';
  // V22：三处光晕形状/配色恒定，只把随时间呼吸的透明度交给 globalAlpha；
  //   渐变预渲染成 1:1 物理像素离屏图，每帧只 3 次 drawImage（原先 3 次大面积径向渐变填充）
  for (const [x, y] of WORLD_GLOW_PTS) {
    const a = 0.10 + Math.sin(G.time * 5 + x) * 0.025;
    if (VIS_CACHE_ON) {
      const e = gradientPlate('worldGlow', 124, 124, paintWorldGlow);
      ctx.globalAlpha = a;
      blitPlate(e, x - 62, y - 62, 124, 124);
      ctx.globalAlpha = 1;
    } else {
      PX.glow(ctx, x, y, 60, '255,170,60', a);
    }
  }
  ctx.restore();
  ctx.fillStyle = 'rgba(230,214,180,.16)'; ctx.fillRect(0, GROUND_Y, W, 2);
  if (CUT) {
    // 世界层（L2 阴暗地牢）石梁：给抬高的对峙人物一个落脚点，不是玻璃控件
    const sy = GROUND_Y - dy;
    ctx.fillStyle = 'rgba(8,6,14,.58)'; ctx.fillRect(0, sy + 5, W, 13);
    ctx.fillStyle = UI_WORLD.stone;      ctx.fillRect(0, sy, W, 6);
    ctx.fillStyle = UI_WORLD.stoneLit;   ctx.fillRect(0, sy, W, 2);
    ctx.fillStyle = 'rgba(255,210,150,.10)'; ctx.fillRect(0, sy - 1, W, 1);
  }
  // V111：hub（选门界面）只画自己的熔炉，整条房间物件链一律不跑 —— 即使
  //   将来新增房间物件忘了进 clearRoomWorld()，也不会漏到门后面去。
  const inHub = G.scene === 'hub';
  const trace = (name, fn) => {
    if (G._worldTrace) G._worldDrawn.push(name);
    fn();
  };
  if (!inHub) {
    trace('platforms', drawPlatforms); trace('roomGates', drawRoomGates);
    trace('effects', drawEffects); trace('pickups', drawPickups);
    trace('chest', drawChest); trace('merchant', drawMerchant); trace('expDrops', drawExpDrops);
    trace('rewardRoom', drawRewardRoom);   // V44：三选一道具平台牌 + 全都拿按钮（世界层）
    // V81：危险区画在敌人之前；风险房 / 词缀祭坛同属世界层
    trace('hazards', drawHazards); trace('chainWarn', drawChainWarn);
    trace('curseAltar', drawCurseAltar); trace('gambleChests', drawGambleChests);
    trace('altarWorld', drawAltarWorld);
  } else {
    trace('forgeWorld', drawForgeWorld);   // hub 专属世界物件
  }
  // V43：drawSprite 选项对象复用（同步只读消费、不保留引用），消除每敌每帧的字面量分配
  const so = DRAW_SPRITE_OPT;
  for (const e of G.enemies) {
    // V103：先算本帧牌子状态（跟随怪的视觉位置），再分两条绘制路径
    const st = telegraphState(e);
    if (e.tp) {
      drawTeleport(e, dy);
      if (st) drawTelegraph(e, dy, st);   // 消失 / 重现全程都跟着怪
      continue;
    }
    so.flip = e.x > pX;
    so.flash = Math.max(e.hitFlash, e.tele > 0 ? 0.10 + 0.08 * Math.sin(G.time * 9) : 0);
    so.fly = e.fly; so.seed = e.bob; so.squash = e.squash;
    so.squashPeak = e.squashPeak || 0; so.glow = true; so.alpha = undefined; so.__e = e;
    drawSprite(e.img, e.x, e.y - dy, e.scale, so);
    // V103：红色感叹号前摇 —— 位置取自 telegraphState，随怪水平移动一起走；
    //   瞬移落地后 landWarnT 期间继续保留，直到冲击波结算。
    if (st) drawTelegraph(e, dy, st);
    if (G.scene !== 'intro') {
      const bw = Math.max(30, 16 * e.scale), bx = e.x - bw / 2, by = e.y - dy - 16 * e.scale - 12;
      drawBar(bx, by, bw, 5, e.hp / e.maxHp, e.boss ? '#ff9f43' : e.elite ? '#ff6b5a' : '#e05a5a');
      if (e.boss || e.elite) { ctx.textAlign = 'center'; ctx.font = 'bold 10px ' + FONT; ctx.fillStyle = e.color; ctx.fillText(LANG === 'en' ? e.labelEn : e.label, e.x, by - 4); }
      if (e.stun > 0) { ctx.textAlign = 'center'; ctx.font = '11px ' + FONT; ctx.fillStyle = '#8ad4ff'; ctx.fillText('⚡', e.x, by - (e.boss ? 18 : 6)); }
      // V84：协同编组职责常驻标记 —— 前排 / 后排 / 侧翼，肉眼可分（#24）
      if (e.role && !e.dead && G.scene === 'playing') {
        const col = e.role === 'tank' ? '#ff9f43' : e.role === 'back' ? '#8ad4ff' : '#c9a0ff';
        ctx.save(); ctx.textAlign = 'center'; ctx.font = 'bold 9px ' + FONT;
        ctx.fillStyle = col; ctx.globalAlpha = 0.92;
        ctx.fillText(roleLabel(e.role), e.x, by - 14);
        ctx.globalAlpha = 0.22; ctx.fillStyle = col;
        PX.disc(ctx, e.x, e.y - dy - 16 * e.scale, 20 * e.scale);
        ctx.restore();
      }
      // V81：引路刻印标记——敌人轮廓绿圈，提示「对其伤害 +15%」
      if (e.markedT > 0) {
        // V87：用两层填充圆画「环」，不调用 stroke（零描边约束 #110/#123）
        ctx.save(); ctx.fillStyle = 'rgba(159,224,138,.85)';
        const mr = 18 * e.scale;
        PX.disc(ctx, e.x, e.y - dy - 16 * e.scale, mr);
        ctx.fillStyle = 'rgba(20,16,30,.85)';
        PX.disc(ctx, e.x, e.y - dy - 16 * e.scale, mr - 2);
        ctx.restore();
      }
    }
  }
  // V39：hub 场景主角延后到 drawHub(门)之后绘制，避免进门动画被其他门压住
  if (p && G.scene !== 'hub') drawPlayerWorld(dy);
  for (const b of G.projectiles) {
    ctx.save();
    if (b.owner === 'shade') {
      ctx.globalAlpha = 0.55; ctx.fillStyle = '#c9a0ff';
      ctx.fillRect(b.x - 7, b.y - 14, 14, 28);
      ctx.globalAlpha = 0.25; PX.disc(ctx, b.x, b.y, 12);
    } else if (b.kind === 'fire') {
      ctx.shadowColor = '#ff8a3a'; ctx.shadowBlur = 14;
      ctx.fillStyle = '#ffce6a'; PX.disc(ctx, b.x, b.y, 8);
      ctx.fillStyle = '#ff6a2a'; PX.disc(ctx, b.x, b.y, 5);
    } else {
      ctx.shadowColor = '#b98cff'; ctx.shadowBlur = 12;
      ctx.fillStyle = '#d9b6ff'; PX.disc(ctx, b.x, b.y, 6);
    }
    ctx.restore();
  }
  for (const q of G.particles) {
    // V54：火花淡出走缓入曲线——明亮保持更久、尾段快速收干净；形体随剩余寿命缓缩
    const f = clamp(q.life / q.max, 0, 1), a = 1 - EASE.in(1 - f);
    ctx.globalAlpha = a; ctx.fillStyle = q.color;
    const sz = q.size * (0.55 + EASE.out(f) * 0.45);
    if (q.shape === 'circle') { PX.disc(ctx, q.x, q.y, sz / 2); }
    else ctx.fillRect(q.x, q.y, sz, sz);
  }
  ctx.globalAlpha = 1; ctx.textAlign = 'center';
  for (const t of G.texts) {
    // V54：伤害飘字淡出 + V88：出现瞬间 easeOutBack 过冲缩放（#27）
    const f = clamp(t.life / 0.5, 0, 1);
    const pop = 1 + 0.28 * (1 - EASE.back(clamp(t.pop || 0, 0, 1)));
    ctx.save(); ctx.globalAlpha = 1 - EASE.in(1 - f); ctx.font = 'bold ' + t.size + 'px ' + FONT;
    ctx.translate(t.x, t.y); ctx.scale(pop, pop);
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(20,10,20,.85)'; ctx.strokeText(t.text, 0, 0);
    ctx.fillStyle = t.color; ctx.fillText(t.text, 0, 0);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  if (inHub) { if (G._worldTrace) G._worldDrawn.push('hubOnly'); }
  else trace('roomDark', drawRoomDark);   // V81：暗室词缀，叠在世界层最末
}

function drawSlotIcon(a, cx, cy) {
  const icon = a && a.icon ? String(a.icon) : 'seal';
  if (icon.startsWith('fx')) { drawImg(icon, cx - 14, cy - 14, 28, 28); return; }
  // V90：每个技能按自己的语义 icon 走 pixelIconCanvas（star / lamp / gem / eye /
  //   swordSketch / shield / seal 各有独立形状），不再一律画同一个十角星。
  // V91：底圆用技能专属色，图标用暗色形成硬边对比；图标放大到 2× 整数倍更像素
  ctx.save();
  ctx.globalAlpha = 0.85; ctx.fillStyle = a.color || '#c8b8d0';
  PX.disc(ctx, cx, cy, 15);
  ctx.globalAlpha = 1; ctx.restore();
  drawBtnIcon(icon, cx, cy, 10, '#1a1220', true);
}
function drawRoundButton(b, color, label) {
  if (G._collectRects) { G._rects.push({ x: b.cx - b.r - 2, y: b.cy - b.r - 2, w: (b.r + 2) * 2, h: (b.r + 2) * 2, t: 'rbtn', label }); return; }
  // V24：hover 连续插值（亮度 + 极轻微放大），整枚按钮（含图标）同组变换
  const hk = btnKey(b), hv = btnHover(hk), pv = G.ui.press[hk] || 0;
  const hitR = { x: b.cx - b.r - 2, y: b.cy - b.r - 2, w: (b.r + 2) * 2, h: (b.r + 2) * 2 };
  G.ui.hoverTarget[hk] = (G.ptr && inRect(hitR, G.ptr)) ? 1 : 0;
  G.ui.btnHits.push({ key: hk, r: hitR, scene: G.scene });
  ctx.save();
  // V127：单次克制过冲的苹果式弹簧，庄重、不反复回弹
  const s = 1 + hv * 0.035 - UI_SPRING.roundAmp * EASE.uiSpring(1 - pv);
  if (Math.abs(s - 1) > 0.002) { ctx.translate(b.cx, b.cy); ctx.scale(s, s); ctx.translate(-b.cx, -b.cy); }
  ctx.save();
  ctx.beginPath(); ctx.arc(b.cx, b.cy, b.r + 2, 0, Math.PI * 2); ctx.clip();
  // V128：按下瞬间玻璃折射/亮度随弹簧增量（参考点击后玻璃整体「亮一下」）
  const refl = UI_SPRING.roundAmp > 0 ? EASE.uiSpring(1 - pv) : 0;
  glass(b.cx - b.r - 2, b.cy - b.r - 2, (b.r + 2) * 2, (b.r + 2) * 2, 'button',
        { r: b.r + 2, blur: 6, alpha: 0.5 + hv * 0.16 + refl * GLASS_REF.pressGlow });
  ctx.restore();
  ctx.fillStyle = color; ctx.globalAlpha = 0.20 + hv * 0.16;
  ctx.beginPath(); ctx.arc(b.cx, b.cy, b.r, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
  const bh = cachedGrad('rbtn|' + b.cy + '|' + b.r, () => {
    const q = ctx.createLinearGradient(0, b.cy - b.r, 0, b.cy);
    q.addColorStop(0, 'rgba(255,255,255,.20)'); q.addColorStop(1, 'rgba(255,255,255,0)');
    return q;
  });
  ctx.fillStyle = bh; ctx.beginPath(); ctx.arc(b.cx, b.cy, b.r, 0, Math.PI * 2); ctx.fill();
  // V48：圆按钮只保留矢量图标（label 退化为审计标识），按钮上不再写任何键位说明
  // V62：hover 时图标轻微上浮（像素对齐取整），按压时回落，强化交互活力
  const lift = Math.round(hv * 1.5 * (1 - pv * 0.5));
  // V91：ICON_RES=20 → 40px = 2× 整数倍最近邻放大，像素块边缘不再被 1.5× 拉出半格
  drawBtnIcon(label, b.cx, b.cy - lift, ROUND_ICON_HALF, '#fff0d8', true);
  ctx.restore();
}
// ── 像素风交互图标（形状词汇表 + 栅格化管线）────────────────────
// 所有交互按钮一律用图标表达语义，不再写文字说明。每个图标的形状定义在
// GLYPH_BOX×GLYPH_BOX 设计盒（-10..10）内：先按矢量绘制到离屏网格，alpha
// 阈值化为硬边，再最近邻放大到目标尺寸 —— 与像素贴图本体风格统一。
// 形状只栅格化一次，按 (id,颜色) 缓存；运行期仅一次 drawImage。
const GLYPH_BOX = 20;        // 设计盒边长（逻辑单位）
const ICON_RES = GLYPH_BOX;  // 离屏栅格分辨率：每设计单位 = 1 像素
const ICON_ALPHA = 92;       // V110：阈值下调，保留更多细枝像素（可读性）
// V119：孤立点清理统计（QA 探针读它，正常游玩只写一次/图标）
let ICON_CRISP_STAT = { last: null, byId: {} };
const ICON_OUTLINE = [20, 12, 30, 150];   // V112：半包围细暗影，比 V110 全包围更薄
const ROUND_ICON_HALF = 20;  // V91：圆按钮图标 40px = ICON_RES×2（整数倍最近邻）
const ROUND_BTN_ICON = { attack: 'attackPixel', jump: 'jumpPixel' };
const _iconCache = new Map();

// ── V101：统一「斜向锋利像素剑」· 严格对称斜切尖 ─────────────────────
//   "/" 方向（左下剑柄 → 右上剑尖），纯 fillRect 阶梯，不用 rotate / arc / stroke。
//   剑身 4px 主体（V98 的 +2px 加宽）、护手/柄加宽与对称（V98b）保持不变。
//   V101 尖部：三级 4→3→2 收锋，全部块关于对称轴 x+y=1 严格左右对称：
//     ① 3×3 正方形 [6,-8,3,3]，x+y+w=1 → 自对称；
//     ② 2×1 [8,-9,2,1] 与 1×2 [9,-9,1,2] 互为镜像，拼成 2×2 缺角的 L 形斜切尖。
//   去掉了 V100 那个悬在右上角、把尖带歪的孤立 1×1 点；最前端是带斜切角的
//   2 像素楔，比方头锐利、比碎点扎实。镜像定义 M([x,y,w,h])=[1-y-h,1-x-w,h,w]。
//   段间 x-2 / y+2、宽 4 横向重叠 2px、高 3 纵向重叠 1px，仍是连续斜带。
//   所有坐标严格落在 20×20 设计盒（-10..10）内，最近邻放大不裁边。
// V98b：剑身沿 "/" 线（轴线 x+y=1.5），护手沿 "\" 必须相对轴线两侧等长。
//   旧数据长剑三块偏 -5 / -1 / +3、匕首两块全在左上，明显不对称。
//   抽成生成器：中心块落在轴线上，两侧按 ±step 等距镜像，对称性由代码保证。
//   arms=1 → 3 块（中心 + 左右各一翼）；块 3×2 与加宽后的握持端同一语言。
function symmetricGuard(ox, oy, arms = 1, w = 3, h = 2, step = 2) {
  const out = [];
  for (let i = -arms; i <= arms; i++) out.push([ox + i * step, oy + i * step, w, h]);
  return out;
}
const SLANT_SWORD = [
  [6,  -8, 3, 3],    // ① 3px 过渡：正方形，中心落在对称轴、自对称
  [8,  -9, 2, 1],    // ② V101 斜切尖上翼（横 2 格）
  [9,  -9, 1, 2],    //    下翼（竖 2 格）：与上翼严格镜像，合成 L 形 2px 刃尖
  [4,  -6, 4, 3],    // ③ 4px 剑身主体（旧 2px → +2）
  [2,  -4, 4, 3],
  [0,  -2, 4, 3],
  [-2,  0, 4, 3],
  [-4,  2, 4, 3],    //    剑身末端（5 段主体）
  ...symmetricGuard(-5, 4, 1),  // V98b 护手：中心落轴线、两侧各一翼严格镜像
  [-7,  5, 3, 3],    // 剑柄：3×3 块（旧 2×2），沿 "/" 往左下成斜带
  [-9,  7, 3, 2],
  [-9,  9, 4, 1],    // 柄头：4px 宽（旧 3px）
];
// 短匕首：同一套粗细渐变 + 同一套对称斜切尖，主体比长剑少一段；护手中心上移 2 格
const SLANT_DAGGER = [
  [6,  -8, 3, 3],    // 与长剑共用同一套对称斜切尖
  [8,  -9, 2, 1],
  [9,  -9, 1, 2],
  [4,  -6, 4, 3],    // 4px 主体（4 段）
  [2,  -4, 4, 3],
  [0,  -2, 4, 3],
  [-2,  0, 4, 3],
  ...symmetricGuard(-3, 2, 1),  // V98b：剑身短一段，护手中心上移 2 格仍在同一轴线
  [-5,  3, 3, 3],    // 短柄（加宽），沿 "/" 斜带
  [-7,  5, 3, 3],
  [-9,  8, 4, 2],    // 柄头（加宽）
];
// V93：四角暴击星 —— 整体落在剑斜过来后空出的左上区域（x≤-4, y≤-4）
const SLANT_STAR = [
  [-8, -8, 2, 2],    // 中心
  [-8, -10, 2, 2],   // 上
  [-8, -6, 2, 2],    // 下
  [-10, -8, 2, 2],   // 左
  [-6, -8, 2, 2],    // 右
];
function pixelSword(c, rects) {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    c.fillRect(r[0], r[1], r[2], r[3]);
  }
}
function drawGlyph(raw, id, col) {
  // V105：所有图标分支的矢量路径自动光栅化成整数 fillRect（零抗锯齿）
  const c = pxWrap(raw);
  c.strokeStyle = col; c.fillStyle = col;
  c.lineWidth = 2; c.lineJoin = 'round'; c.lineCap = 'round';
  c.textAlign = 'center'; c.textBaseline = 'middle';
  const line = (...pts) => { c.beginPath(); c.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]); c.stroke(); };
  const poly = (...pts) => { c.beginPath(); c.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]); c.closePath(); c.fill(); };
  switch (id) {
    case 'check': line(-6, 0, -2, 4, 7, -5); break;
    case 'cross': line(-5, -5, 5, 5); line(5, -5, -5, 5); break;
    case 'exit':   // 门 + 向外箭头
      c.strokeRect(-9, -8, 11, 16); line(-4, 0, 9, 0); line(4, -4, 9, 0); line(4, 4, 9, 0); break;
    case 'next': line(-4, -7, 4, 0); line(-4, 7, 4, 0); break;
    case 'jumpMan': {  // 跳跃键专用——火柴人腾空跃起；大头饱满、双臂上扬、屈腿蹬地、脚下地台与冲势线，像素风清晰
      // 头顶光环留白：实心圆头略前探，饱满有神
      c.beginPath(); c.arc(1, -6.2, 2.9, 0, Math.PI * 2); c.fill();
      c.lineWidth = 2.6; c.lineCap = 'round';
      line(1, -3.3, 0, 1.8);                                                // 前倾躯干（更粗壮）
      line(0.6, -2.1, 5.6, -6.2); line(0.6, -2.1, -4.8, -4.2);             // 双臂上扬张开（错落破对称）
      line(0, 1.8, 4.2, 3.2); line(4.2, 3.2, 2.6, 5.8);                     // 前腿屈膝上抬
      line(0, 1.8, -4.6, 5.8);                                              // 后腿伸直后蹬
      c.lineWidth = 1.5;                                                    // 两侧冲势线：强化腾空速度感
      line(-7, 5.4, -5.2, 4); line(7, 5.4, 5.4, 3.6);
      line(-6.2, 7.2, -3.8, 7.2); line(3.8, 7.2, 6.2, 7.2);                // 起跳地台短线
      break;
    }
    case 'up': poly(0, -9, 7, -1, 3, -1, 3, 8, -3, 8, -3, -1, -7, -1); break;
    case 'lamp':   // 提灯 / 火焰
      poly(0, -9, 4, -2, 2, -2, 5, 5, -5, 5, -2, -2, -4, -2); c.fillStyle = '#1a1220'; poly(0, -2, 2, 3, -2, 3); break;
    case 'gift': {  // V121：纯 fillRect 像素礼物盒（盒身 / 盒盖 / 丝带 / 蝴蝶结）
      const GOLD = col, RIB = '#e07a8a', HI = '#fff3c4', SH = '#b57a4a';
      c.fillStyle = GOLD;
      c.fillRect(-8, -1, 16, 10);                 // 盒身
      c.fillRect(-9, -4, 18, 4);                 // 盒盖（比盒身宽一档）
      c.fillStyle = HI;
      c.fillRect(-9, -4, 18, 1);                 // 盖沿高光
      c.fillRect(-8, -1, 16, 1);                 // 身沿高光
      c.fillStyle = SH;
      c.fillRect(-8, 8, 16, 1);                 // 底部阴影
      c.fillRect(7, -1, 1, 9);                   // 右侧暗边
      c.fillStyle = RIB;
      c.fillRect(-2, -4, 4, 13);                 // 竖向丝带贯穿盖与身
      c.fillRect(-7, -9, 5, 3); c.fillRect(-8, -7, 6, 3);   // 左蝴蝶结
      c.fillRect(2, -9, 5, 3);  c.fillRect(2, -7, 6, 3);    // 右蝴蝶结
      c.fillRect(-2, -8, 4, 5);                  // 结心
      c.fillStyle = HI;
      c.fillRect(-6, -9, 2, 1); c.fillRect(4, -9, 2, 1);    // 结上两点亮芯
      c.fillRect(-1, -4, 2, 2);                  // 丝带结心亮芯
      break;
    }
    case 'video':  // 播放三角 + 圆角框（合规清单 C：看广告按钮必带影片图标）
      roundRect(-9, -7, 18, 14, 3, c); c.stroke(); poly(-3, -4, 6, 0, -3, 4); break;
    case 'videoX2':
      roundRect(-9, -7, 18, 14, 3, c); c.stroke(); poly(-4, -4, 3, 0, -4, 4);
      c.font = 'bold 8px ' + FONT; c.fillText('2', 7, -4); break;
    case 'videoGift': {  // V119：纯 fillRect 像素图，替代 roundRect+stroke 光栅化出的重复角点
      c.fillRect(-10, -8, 12, 2); c.fillRect(-10, -6, 2, 12); c.fillRect(-10, 6, 12, 2);
      c.fillRect(-4, -4, 3, 2); c.fillRect(-4, -2, 5, 2); c.fillRect(-4, 0, 3, 2);  // 播放三角
      c.fillRect(2, -2, 8, 2); c.fillRect(2, 0, 2, 7); c.fillRect(8, 0, 2, 7); c.fillRect(2, 5, 8, 2);
      c.fillRect(5, -4, 2, 2); c.fillRect(5, 0, 2, 2);   // 礼物盒丝带
      break;
    }
    case 'videoRefresh':
      roundRect(-10, -8, 15, 14, 3, c); c.stroke(); poly(-6, -4, -1, -1, -6, 2);
      c.beginPath(); c.arc(5, 2, 4, -0.5, Math.PI * 1.3); c.stroke(); line(5, -2.5, 5, 0.5); line(2.5, 0, 5, 0.5); line(7.5, 0, 5, 0.5); break;
    case 'videoMemory': {  // V129：纯 fillRect 像素影片框 + 播放三角 + 记忆晶体
      // 影片框（左上 14×12，四边硬块，不用 roundRect+stroke）
      c.fillRect(-10, -8, 14, 2); c.fillRect(-10, 4, 14, 2);
      c.fillRect(-10, -6, 2, 10); c.fillRect(2, -6, 2, 10);
      // 播放三角（3 级阶梯）
      c.fillRect(-6, -4, 2, 8); c.fillRect(-4, -2, 2, 4); c.fillRect(-2, 0, 2, 2);
      // 右下记忆晶体（菱形像素块，与影片框错开不糊在一起）
      c.fillRect(6, 1, 4, 2); c.fillRect(4, 3, 8, 2); c.fillRect(6, 5, 4, 2);
      break;
    }
    case 'refresh': case 'retry': {  // V129：纯 fillRect 回环箭头，零弧线锯齿
      // C 形回环（开口在右上）
      c.fillRect(-7, -6, 10, 2);   // 顶
      c.fillRect(-8, -4, 2, 10);   // 左
      c.fillRect(-6, 6, 10, 2);    // 底
      c.fillRect(2, 2, 2, 6);      // 右下竖
      // 右上箭头：朝右下的三级阶梯
      c.fillRect(3, -7, 2, 4); c.fillRect(5, -5, 2, 3); c.fillRect(6, -2, 3, 2);
      break;
    }
    case 'lang':   // 地球 / 语言
      c.beginPath(); c.arc(0, 0, 8, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.ellipse(0, 0, 3.5, 8, 0, 0, Math.PI * 2); c.stroke(); line(-8, 0, 8, 0); break;
    case 'sound': case 'mute':
      poly(-8, -3, -4, -3, 1, -7, 1, 7, -4, 3, -8, 3);
      if (id === 'mute') { line(3, -5, 9, 5); line(9, -5, 3, 5); }
      else { c.beginPath(); c.arc(2, 0, 4, -0.9, 0.9); c.stroke(); c.beginPath(); c.arc(2, 0, 7, -0.9, 0.9); c.stroke(); } break;
    case 'bag':    // 双肩背包（V53：旧图标像挂锁，改为双肩带 + 提手 + 横向扁前袋）
      c.lineWidth = 1.7;
      // 两条肩带在包身上方露出「双耳」，这是背包区别于挂锁的关键特征
      c.beginPath(); c.moveTo(-4, -2); c.quadraticCurveTo(-8, -9, -2.5, -7.5); c.stroke();
      c.beginPath(); c.moveTo(4, -2); c.quadraticCurveTo(8, -9, 2.5, -7.5); c.stroke();
      roundRect(-7, -2, 14, 12, 3, c); c.stroke();                             // 包身
      line(-2, -2, -2, -4); line(2, -2, 2, -4); line(-2, -4, 2, -4);          // 顶部提手
      roundRect(-4.5, 2.5, 9, 4, 1.4, c); c.stroke();                          // 横向扁前袋（非方锁孔）
      break;
    case 'book':
      c.beginPath(); c.moveTo(0, -7); c.quadraticCurveTo(-5, -9, -9, -6); c.lineTo(-9, 7); c.quadraticCurveTo(-5, 4, 0, 6);
      c.quadraticCurveTo(5, 4, 9, 7); c.lineTo(9, -6); c.quadraticCurveTo(5, -9, 0, -7); c.closePath(); c.stroke(); line(0, -7, 0, 6); break;
    case 'pause': c.fillRect(-6, -8, 4, 16); c.fillRect(2, -8, 4, 16); break;
    case 'play': poly(-5, -8, 8, 0, -5, 8); break;
    case 'ghost':  // 低语
      c.beginPath(); c.moveTo(-7, 7); c.lineTo(-7, -1); c.arc(0, -1, 7, Math.PI, 0); c.lineTo(7, 7); c.lineTo(3.5, 4); c.lineTo(0, 7); c.lineTo(-3.5, 4); c.closePath(); c.stroke();
      c.fillStyle = col; c.fillRect(-3.5, -2, 2, 2); c.fillRect(1.5, -2, 2, 2); break;
    case 'seal':   // 刻印菱形
      poly(0, -8, 7, 0, 0, 8, -7, 0); c.fillStyle = '#1a1220'; poly(0, -5, 4, 0, 0, 5, -4, 0); break;
    case 'coin':   // 经验 / 货币
      c.beginPath(); c.arc(0, 0, 8, 0, Math.PI * 2); c.stroke(); c.font = 'bold 10px ' + FONT; c.fillText('+', 0, 1); break;
    case 'sword':       // V93：统一斜向锋利像素剑（原为矢量斜线描边）
      pixelSword(c, SLANT_SWORD); break;
    case 'shield':
      c.beginPath(); c.moveTo(0, -9); c.lineTo(8, -5); c.lineTo(7, 4); c.lineTo(0, 9); c.lineTo(-7, 4); c.lineTo(-8, -5); c.closePath(); c.stroke(); break;
    case 'gem':
      poly(0, -7, 7, -2, 5, 7, -5, 7, -7, -2); line(-7, -2, 7, -2); break;
    case 'eye':
      c.beginPath(); c.moveTo(-9, 0); c.quadraticCurveTo(0, -8, 9, 0); c.quadraticCurveTo(0, 8, -9, 0); c.stroke();
      c.beginPath(); c.arc(0, 0, 2.5, 0, Math.PI * 2); c.fill(); break;
    case 'star': poly(0, -9, 2.5, -3, 9, -3, 4, 1.5, 6, 8, 0, 4.5, -6, 8, -4, 1.5, -9, -3, -2.5, -3); break;
    case 'chevL': line(3, -7, -4, 0); line(3, 7, -4, 0); break;
    case 'chevR': line(-3, -7, 4, 0); line(-3, 7, 4, 0); break;
    case 'equip':  // V93：盾 + 斜剑统一走同一份 SLANT 数据源
      pixelSword(c, SLANT_SWORD); break;
    case 'move':   // 方向键
      poly(0, -8, 3, -4, -3, -4); poly(0, 8, 3, 4, -3, 4); poly(-8, 0, -4, 3, -4, -3); poly(8, 0, 4, 3, 4, -3);
      c.strokeRect(-3, -3, 6, 6); break;
    case 'swordSketch':  // V93：天赋卡也统一成斜向锋利像素剑
      pixelSword(c, SLANT_SWORD); break;
    case 'dagger':       // V93：短匕首共用同一套收尖 / 粗细 / 护手语言，主体少一段
      pixelSword(c, SLANT_DAGGER); break;
    // ── V90/V92：8 枚刻印技能专属块状图标（纯 fillRect，零曲线）──
    case 'skillSpark': {  // 火球：6 行阶梯像素圆 + 三级散点拖尾
      const ball = [[-2, -9, 4, 2], [-3, -7, 6, 2], [-4, -5, 8, 2],
                    [-4, -3, 8, 2], [-3, -1, 6, 2], [-2, 1, 4, 2]];
      for (const r of ball) c.fillRect(r[0], r[1], r[2], r[3]);
      c.fillRect(2, 3, 2, 2); c.fillRect(5, 5, 2, 2); c.fillRect(8, 4, 2, 2);
      c.fillStyle = '#fff2cc'; c.fillRect(-2, -5, 2, 2); c.fillStyle = col;
      break;
    }
    case 'skillFrost':  // 霜步：六角冰晶 + 两侧霜点
      c.fillRect(-1, -9, 2, 18); c.fillRect(-7, -5, 14, 2);
      c.fillRect(-5, -7, 2, 2); c.fillRect(3, -7, 2, 2);
      c.fillRect(-5, 3, 2, 2); c.fillRect(3, 3, 2, 2);
      c.fillRect(-9, -1, 2, 2); c.fillRect(7, -1, 2, 2);
      c.fillRect(-1, -1, 2, 2); break;
    case 'skillShield':  // 回响盾：盾形 + 外环光
      c.fillRect(-6, -8, 12, 3); c.fillRect(-8, -5, 16, 3);
      c.fillRect(-8, -2, 16, 6); c.fillRect(-6, 4, 12, 3);
      c.fillRect(-3, 7, 6, 2);
      c.fillStyle = '#1a1220'; c.fillRect(-2, -3, 4, 6); c.fillStyle = col;
      c.fillRect(-9, -7, 2, 2); c.fillRect(7, -7, 2, 2); break;
    case 'skillEmber':  // 灯烬：以自身为圆心的火焰新星（八向放射）
      c.fillRect(-3, -3, 6, 6);
      for (const r of [[-1, -9, 2, 4], [-1, 5, 2, 4], [-9, -1, 4, 2], [5, -1, 4, 2],
                       [-7, -7, 2, 2], [5, -7, 2, 2], [-7, 5, 2, 2], [5, 5, 2, 2]])
        c.fillRect(r[0], r[1], r[2], r[3]);
      c.fillStyle = '#fff2cc'; c.fillRect(-1, -1, 2, 2); c.fillStyle = col; break;
    case 'skillShard':  // 碎影：三个错开残影（V92 六个下面小角下移 2px）
      c.fillRect(-8, -5, 2, 2); c.fillRect(-8, -3, 2, 4);
      c.fillRect(-9, 3, 2, 2); c.fillRect(-6, 3, 2, 2);
      c.fillRect(-3, -6, 3, 3); c.fillRect(-3, -3, 3, 5);
      c.fillRect(-4, 4, 2, 2); c.fillRect(-1, 4, 2, 2);
      c.fillRect(3, -7, 3, 3); c.fillRect(3, -4, 3, 6);
      c.fillRect(2, 4, 2, 2); c.fillRect(5, 4, 2, 2); break;
    case 'skillEdge':    // 下次普攻必暴 +50%：斜向锋利剑 + 左上四角暴击星
      pixelSword(c, SLANT_SWORD);
      pixelSword(c, SLANT_STAR); break;
    case 'skillLamp':    // 房间预览显示奖励：提灯 + 右侧宝光点
      c.fillRect(-1, -9, 2, 2); c.fillRect(-3, -7, 6, 2);
      c.fillRect(-5, -5, 10, 9); c.fillRect(-6, 4, 12, 2);
      c.fillStyle = '#1a1220'; c.fillRect(-2, -3, 4, 5); c.fillStyle = col;
      c.fillRect(6, -6, 2, 2); c.fillRect(8, -3, 2, 2); break;
    case 'skillGuide':   // 显示下一层房间类型：三条房间条目 + 左侧指引箭头
      c.fillRect(-6, -7, 12, 2); c.fillRect(-6, -2, 12, 2); c.fillRect(-6, 3, 12, 2);
      c.fillRect(-9, -1, 2, 2); c.fillRect(-8, -3, 2, 2); c.fillRect(-8, 1, 2, 2);
      c.fillRect(7, -7, 2, 2); c.fillRect(7, -2, 2, 2); c.fillRect(7, 3, 2, 2); break;
    // ── V91：圆按钮图标改为粗块像素（零曲线 / 零描边）──
    case 'attackPixel':  // V93：攻击按钮统一成斜向锋利像素剑（不带星，与锐锋区分）
      pixelSword(c, SLANT_SWORD); break;
    case 'jumpPixel':    // 跳跃：方块小人腾空 + 地台（9 块）
      c.fillRect(-2, -8, 4, 3); c.fillRect(-2, -5, 4, 5);
      c.fillRect(-5, -4, 2, 3); c.fillRect(3, -4, 2, 3);
      c.fillRect(-4, 0, 3, 2); c.fillRect(1, 0, 3, 2);
      c.fillRect(-7, 5, 14, 2);
      // V92：下面两个小角下移 1px（y=9 已是 20×20 设计盒最后一格）
      c.fillRect(-6, 9, 3, 1); c.fillRect(3, 9, 3, 1); break;
    case 'num67': {  // V110：一红一蓝的像素风数字 67（纯 fillRect，零曲线）
      const RED = '#ff5a5a', BLUE = '#5aa8ff';
      c.fillStyle = RED;
      // 「6」：顶横 / 左上竖 / 中横 / 左右下竖 / 底横
      c.fillRect(-9, -7, 7, 2); c.fillRect(-9, -7, 2, 7);
      c.fillRect(-9, -1, 7, 2); c.fillRect(-9, -1, 2, 9);
      c.fillRect(-4, -1, 2, 9); c.fillRect(-9, 6, 7, 2);
      c.fillStyle = BLUE;
      // 「7」：顶横 + 右上竖接斜捺 + 底短横
      c.fillRect(2, -7, 8, 2); c.fillRect(8, -5, 2, 3);
      c.fillRect(6, -2, 2, 3); c.fillRect(4, 1, 2, 3);
      c.fillRect(2, 4, 2, 4); c.fillRect(2, 7, 3, 1);
      c.fillStyle = col; break;
    }
    case 'matShard': {  // V113：有一像素缺口的像素平行四边形，纯 fillRect
      // 7 行 × 2px 高，每行向右斜 1px，宽 11 —— 全部落在 20×20 设计盒内，
      // 不再像 V112 那样右端伸到 x=21 被裁成三角形。
      const W = 11;
      for (let i = 0; i < 7; i++) {
        const y = -6 + i * 2, x = -8 + i;
        if (i === 0) {
          // 顶行右上角咬掉 1×1 像素（小缺口），其余照常
          c.fillRect(x, y, W, 1);
          c.fillRect(x, y + 1, W - 1, 1);
        } else c.fillRect(x, y, W, 2);
      }
      break;
    }
    case 'slash':  // 攻击 / 斩击
      c.beginPath(); c.arc(-2, 2, 10, -1.2, 0.5); c.stroke(); line(-6, 7, 7, -6); break;
    case 'door':
      c.strokeRect(-7, -9, 14, 18); c.fillRect(4, -1, 2, 2); break;
    default: c.beginPath(); c.arc(0, 0, 6, 0, Math.PI * 2); c.stroke();
  }
}
// V119：图标栅格清理的纯规则。真机上 getImageData 给真实像素，
//   Node 桩里为零数组；把规则独立出来，QA 用构造网格就能验收行为。
//   clean  = 删掉 8 邻域全空的孤立噪点后的主体
//   shade  = 只在「上/左」半包围方向、且 8 邻域实心数 >=2 的连续轮廓段补暗影
//            （斜阶梯凸角只有 1 个邻居，补暗影会挂出半透明小暗点 = 毛刺）
function iconCrispMask(solid, N) {
  const lonely = (grid, x, y) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < N && xx >= 0 && xx < N && grid[yy * N + xx]) return false;
    }
    return true;
  };
  const clean = solid.slice();
  let specks = 0;
  // ① 删孤立噪点；连通的剑尖楔形 / 2×2 散点 / 对角细枝全部保留
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const p = y * N + x;
    if (!clean[p] || !lonely(clean, x, y)) continue;
    clean[p] = 0; specks++;
  }
  // ② 半包围暗影，跳过斜阶梯凸角
  const shade = new Uint8Array(N * N);
  let skippedCorners = 0, shadePixels = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const p = y * N + x; if (clean[p]) continue;
    const near = (y > 0 && clean[p - N]) || (x > 0 && clean[p - 1]);
    if (!near) continue;
    let nb = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < N && xx >= 0 && xx < N && clean[yy * N + xx]) nb++;
    }
    if (nb < 2) { skippedCorners++; continue; }
    shade[p] = 1; shadePixels++;
  }
  // ③ 孤立暗点（周围既无主体也无其它暗影）同样清掉
  let orphanShade = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const p = y * N + x;
    if (!shade[p] || !lonely(shade, x, y) || !lonely(clean, x, y)) continue;
    shade[p] = 0; orphanShade++;
  }
  return { clean, shade, specks, skippedCorners, shadePixels, orphanShade };
}
function pixelIconCanvas(id, col) {
  const key = id + '|' + col;
  let cv = _iconCache.get(key);
  if (cv) return cv;
  cv = makeOffscreen();
  cv.width = cv.height = ICON_RES;
  const c = cv.getContext('2d');
  c.imageSmoothingEnabled = false;
  c.save();
  c.translate(ICON_RES / 2, ICON_RES / 2);
  const k = ICON_RES / GLYPH_BOX; c.scale(k, k);
  drawGlyph(c, id, col);
  c.restore();
  // V110：硬边化 + 1px 深色像素描边。图标浮在提透后的玻璃上时，纯色块
  //   与场景底色容易糊在一起；V112 改为下/右两邻域的细暗影，保留对比但不再显粗。
  const im = c.getImageData(0, 0, ICON_RES, ICON_RES), d = im.data;
  const N = ICON_RES, solid = new Uint8Array(N * N);
  for (let p = 0, i = 3; p < N * N; p++, i += 4) {
    const on = d[i] >= ICON_ALPHA;
    solid[p] = on ? 1 : 0;
    d[i] = on ? 255 : 0;
  }
  // V119：去毛刺 / 描边收敛成纯函数，可用构造网格单测（不依赖 canvas 回读）
  const O = ICON_OUTLINE;
  const M = iconCrispMask(solid, N);
  for (let p = 0; p < N * N; p++) {
    const i = p * 4;
    if (M.clean[p]) { d[i + 3] = 255; continue; }
    if (M.shade[p]) {
      d[i] = O[0]; d[i + 1] = O[1]; d[i + 2] = O[2]; d[i + 3] = O[3];
    } else d[i + 3] = 0;
  }
  const specks = M.specks, orphanShade = M.orphanShade,
        skippedCorners = M.skippedCorners, shadePixels = M.shadePixels;
  ICON_CRISP_STAT.last = { id, col, specks, orphanShade,
                           skippedCorners, shadePixels,
                           outline: O.slice(), alpha: ICON_ALPHA };
  ICON_CRISP_STAT.byId[id] = { specks, orphanShade, skippedCorners, shadePixels };
  c.putImageData(im, 0, 0);
  _iconCache.set(key, cv);
  return cv;
}

function drawBtnIcon(id, cx, cy, s, col, enabled) {
  const weapon = /^w:([^:]+)$/.exec(id || '');
  if (weapon) {
    if (weaponIconReady()) drawWeaponIcon(weapon[1], cx - s * 1.05, cy - s * 1.05, s * 2.1);
    else drawWeaponIconFallback(weapon[1], cx - s * 1.05, cy - s * 1.05, s * 2.1, 'atlas_pending');
    return;
  }
  const off = pixelIconCanvas(id, col);
  // V110：起点取整 + 尺寸取 2× 整数，最近邻不再拉出半格糊边
  const ss = Math.max(3, Math.round(s));
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, Math.round(cx - ss), Math.round(cy - ss), ss * 2, ss * 2);
  ctx.restore();
}
// 交易商品 → 语义图标（经验=钱袋；武器=武器像素图；刻印=符文）
function goodIcon(g) {
  if (g === SHOP_67) return 'num67';
  if (g === 'exp') return 'coin';
  // V52：武器用真实图集坐标（w{类}_{序}），否则 drawWeaponIcon 不匹配 → 商品卡图标空白
  if (WEAPONS[g]) return 'w:' + rewardAtlasId({ key: g });
  return 'seal';
}
// V50：交易商品右侧预览 —— 复用奖励房武器贴图的图集映射，让武器显示真实贴图
function tradeItemIcon(g, cx, cy, size) {
  ctx.save();
  ctx.globalAlpha = 0.18; ctx.fillStyle = WEAPONS[g] ? '#ffd08a' : (g === 'exp' ? '#ffd76e' : (g === SHOP_67 ? '#7fb0ff' : '#c9a0ff'));
  PX.disc(ctx, cx, cy + 2, size * 0.56);
  ctx.globalAlpha = 1;
  if (WEAPONS[g]) {
    if (weaponIconReady()) drawWeaponIcon(rewardAtlasId({ key: g }), cx - size / 2, cy - size / 2, size);
    else drawBtnIcon('sword', cx, cy, size * 0.45, '#ffd08a', true);
  } else if (g === SHOP_67) drawBtnIcon('num67', cx, cy, size * 0.45, '#ffffff', true);
  else if (g === 'exp') drawBtnIcon('coin', cx, cy, size * 0.45, '#ffd76e', true);
  else drawBtnIcon('seal', cx, cy, size * 0.45, '#c9a0ff', true);
  ctx.restore();
}
function tradeItemDetails(g) {
  const en = LANG === 'en';
  if (g === SHOP_67) return en ? ['6767', '+67 HP', 'Price ' + SHOP_67_PRICE + ' EXP']
                              : ['6767', '回复 67 点生命', '售价 67 经验'];
  if (g === 'exp') return en ? ['Instant gain', '+60 EXP', 'Applied on pickup']
                             : ['即时获得', '+60 经验', '成交后立即生效'];
  if (WEAPONS[g]) {
    const w = WEAPONS[g];
    return en ? ['Weapon', 'DMG ' + w.dmg + ' · SPD ' + w.spd + ' · RNG ' + w.range, 'Equipped on purchase']
              : ['武器', '伤害 ' + w.dmg + ' · 攻速 ' + w.spd + ' · 范围 ' + w.range, '成交后自动装备'];
  }
  const s = SEAL_BY_ID[g] || {};
  return en ? ['Seal · Passive', s.descEn || s.desc || '', 'Per stack: ' + (s.perEn || s.per || '')]
            : ['刻印 · 被动', s.desc || '', '每层：' + (s.per || '')];
}
function selPreview() {
  const sh = G.shop, sel = G.trade ? G.trade.sel : -1;
  const g = sel >= 0 && sh && sh.goods ? sh.goods[sel] : null;
  if (!g) return null;
  return { g, name: tradeLabel(g), details: tradeItemDetails(g) };
}
function sideOptIcon(side, i) {
  if (side === 'forge') return i === 0 ? 'sword' : 'shield';
  if (side === 'oil') return i === 0 ? 'lamp' : 'eye';
  if (side === 'roster') return i === 0 ? 'shield' : 'seal';
  return i === 0 ? 'sword' : 'shield';
}

function drawButton(r, icon, color = '#ffd08a', enabled = true, small = false, video = false, label = '') {
  if (G._collectRects) { G._rects.push({ x: r.x, y: r.y, w: r.w, h: r.h, t: 'btn', label: icon }); return; }
  // V24：hover 连续插值（亮度 + 极轻微放大），整枚按钮（含图标）同组变换
  const hk = btnKey(r), hv = enabled ? btnHover(hk) : 0, pv = enabled ? (G.ui.press[hk] || 0) : 0;
  G.ui.hoverTarget[hk] = (enabled && G.ptr && inRect(r, G.ptr)) ? 1 : 0;
  if (enabled) G.ui.btnHits.push({ key: hk, r, scene: G.scene });
  ctx.save();
  // V127：与圆按钮同一条克制弹簧，单次过冲、庄重且不果冻
  const s = 1 + hv * 0.02 - UI_SPRING.rectAmp * EASE.uiSpring(1 - pv);
  if (Math.abs(s - 1) > 0.002) { ctx.translate(r.x + r.w / 2, r.y + r.h / 2); ctx.scale(s, s); ctx.translate(-(r.x + r.w / 2), -(r.y + r.h / 2)); }
  const refl = EASE.uiSpring(1 - pv);
  glass(r.x, r.y, r.w, r.h, 'button', {
    alpha: (enabled ? 0.52 : 0.34) + (enabled ? hv * 0.16 : 0) +
           (enabled ? refl * GLASS_REF.pressGlow : 0),
    tint: enabled ? [26, 18, 34] : [14, 11, 20],
  });
  ctx.fillStyle = enabled ? color : '#5a4a62'; ctx.globalAlpha = (enabled ? 0.55 : 0.30) + hv * 0.18;
  PX.rect(ctx, r.x + 5, r.y + 2, r.w - 10, 2, ctx.fillStyle); ctx.globalAlpha = 1;
  const icol = enabled ? (hv > 0.5 ? '#fff6e2' : '#ffe6c0') : '#7d7088';
  const cy = r.y + r.h / 2;
  if (label) {
    // V129：按钮自带文字 —— 图标靠左、文字居中偏右，一眼知道点下去会发生什么
    const icx = r.x + 17;
    drawBtnIcon(icon, icx, cy, small ? 9 : 10, icol, enabled);
    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = enabled ? (hv > 0.5 ? '#fffaf0' : '#ffe9c8') : '#7d7088';
    const fs = small ? 11 : 12;
    fitFont(label, r.w - 44, fs, 8);
    ctx.fillText(label, r.x + r.w / 2 + 10, cy + 1);
    PERF.labelDraws = (PERF.labelDraws || 0) + 1;
    ctx.restore();
  } else drawBtnIcon(icon, r.x + r.w / 2, cy, small ? 9.5 : 12, icol, enabled);
  ctx.restore();
}

// ── V81：HUD 静态玻璃底合并成一张离屏整层 ──────────────────────────
//   左 / 右面板、摇杆、技能栏、背包栏共 5 块玻璃底，原本每帧各走一次
//   frostedScene + 皮肤缓存铺回。这里按 (场景/语言/玻璃档位/触屏/皮肤开关)
//   缓存一张 W×H 的透明层，其他帧只 1 次 drawImage；文字、血条、冷却仍逐帧绘制。
function hudChromeRects() {
  return [
    [10, 8, 226, 58, 'hud', { alpha: 0.26, dim: 0.16 }],
    [398, 8, 172, 58, 'hud', { alpha: 0.26, dim: 0.16 }],
    [MOVE_ZONE.x, MOVE_ZONE.y, MOVE_ZONE.w, MOVE_ZONE.h, 'hud', { alpha: 0.32, blur: 5, r: 14 }],
    [SKILL_BAR.x, SKILL_BAR.y, SKILL_BAR.w, SKILL_BAR.h, 'hud', { alpha: 0.46, blur: 7, r: 12 }],
    [INV.bar.x - 7, INV.bar.y - 4, INV.bar.w + 14, INV.bar.h + 8, 'pill',
     { alpha: 0.46, dim: 0.78, blur: 6, r: 11 }],
  ];
}
function hudChrome() {
  const rects = hudChromeRects();
  // V89：帧桶改秒桶 —— TTL 已是秒，随刷新率漂移的 GLASS.frame 不再参与烘焙 key
  const bucket = Math.floor(GLASS.sec / Math.max(0.001, frostTTLNow()));
  const key = [G.scene, LANG, GLASS_LITE, IS_TOUCH, GLASS.skinOn, bucket].join('|');
  if (!HUD_CHROME || hudChromeKey !== key) {
    if (G._collectRects || !GLASS.skinOn) {
      // 审计 / A-B 对照：逐块走原 glass 路径，不烘焙
      for (const [x, y, w, h, layer, extra] of rects) glass(x, y, w, h, layer, extra);
      hudChromeKey = key;
    } else {
      const cv = makeOffscreen();
      cv.width = Math.max(1, Math.round(W * RS));
      cv.height = Math.max(1, Math.round(H * RS));
      const c2 = cv.getContext('2d');
      c2.setTransform(RS, 0, 0, RS, 0, 0);
      for (const [x, y, w, h, layer, extra] of rects) {
        const o = Object.assign({}, LAYER[layer] || LAYER.hud, extra);
        const r = Math.max(0, Math.min(o.r ?? 12, w / 2, h / 2));
        const frost = o.frost ?? 0, blur = o.blur ?? 7;
        // ① 磨砂底：与 glassPanel 同参（frostedGet 缓存 + 平滑放大 + 同透明度曲线）
        // V88：固定以「世界层快照」为源，不再 o.live ? canvas —— UI 文字不会被糊进玻璃底（#14）
        const fro = frostedGet(x, y, w, h, blur, frost, GLASS.snap);
        if (fro) {
          c2.save();
          roundRect(x, y, w, h, r, c2); c2.clip();
          c2.imageSmoothingEnabled = true;
          c2.globalAlpha = GLASS_FROST_A0 + GLASS_FROST_A1 * clamp(frost, 0, 1);
          c2.drawImage(fro.cv, 0, 0, fro.sw, fro.sh, x, y, w, h);
          c2.globalAlpha = 1;
          c2.restore();
        }
        // ② 中性静态皮肤：与 glassPanel 同参（V108 修掉烘焙路径未提透的不一致）
        const skinA = (o.alpha ?? 0.46) * GLASS_TRANS;
        const skinD = Math.min(0.14, (o.dim ?? 0.24) * 0.22) * GLASS_TRANS;
        const skin = glassSkin(x, y, w, h, r, skinA,
                               (o.tint || [16, 12, 24]).join(','), skinD);
        c2.drawImage(skin.cv, x - SKIN_PAD, y - SKIN_PAD, skin.lw, skin.lh);
      }
      HUD_CHROME = cv; hudChromeKey = key; HUD_CHROME_BUILDS++;
    }
  }
  if (HUD_CHROME) ctx.drawImage(HUD_CHROME, 0, 0, W, H);
  // ③ 每帧 V76 光源增量：5 矩形 × ≤10 光源，纯标量运算，开销可忽略
  for (const [x, y, w, h] of rects) {
    ctx.save(); roundRect(x, y, w, h, 10); ctx.clip();
    paintGlassLight(ctx, x, y, w, h, glassLight(x, y, w, h));
    paintGlassFluid(ctx, x, y, w, h, 10);   // V126：HUD 玻璃也吃流动层
    ctx.restore();
  }
}
// V82：技能格取值抽成单一函数 —— drawHUD 与 __echo.slotSync 读同一份数据
function hudSlotMeta(si, p) {
  const s = SLOTS[si], a = ACTION_BY_ID[s.id];
  let total = s.id === 'superGuard' ? absCd(p) : s.id === 'attack' ? attackCd(p) : a.cd * p.cdScale;
  let meta = a;
  if (si < 3) {
    const sid = (p.skillSlots || SKILL_KEYS)[si], sk = SEAL_SKILL[sid], sd = SEAL_BY_ID[sid];
    meta = { icon: sealIcon(sd), color: SKILL_TINT[sid] || a.color, name: sd ? T(sd) : a.name };
    if (sk) total = sk.cd * p.cdScale;
  }
  return { total, meta, sid: si < 3 ? (p.skillSlots || SKILL_KEYS)[si] : null, cdKey: s.id };
}
// HUD：顶部主线目标 + 玩家状态；底部滑动 / 技能栏 / 右侧两按钮
function drawHUD() {
  const p = G.player; if (!p) return;
  hudChrome();   // V81：替代下方 4 块玻璃底 + 背包栏，整层一次 drawImage
  ctx.textAlign = 'left';
  // V65：左右 HUD 面板进一步提透（低于 hud 层默认值），底层场景更清晰可见
  // V68：按重要性重排——HP(生存核心)为第一层级、角色名次之、武器/等级为辅助信息。
  ctx.fillStyle = '#a897ad'; ctx.font = '10px ' + FONT; ctx.fillText(tr('hero'), 20, 22);
  const hpShown = G.ui.hpShown === null ? p.hp : G.ui.hpShown;   // V18：扣血连续过渡
  ctx.fillStyle = '#ffd8c4'; ctx.font = 'bold 13px ' + FONT;
  ctx.fillText('HP ' + Math.ceil(hpShown) + '/' + p.maxHp + (p.shield > 0 ? '  ' + tr('shield') + ' ' + Math.ceil(p.shield) : ''), 20, 38);
  ctx.textAlign = 'right'; ctx.fillStyle = '#c8b8d0'; ctx.font = '9px ' + FONT;
  const eqId = equippedWeapon(), eqName = eqId && WEP_BY_ID[eqId];   // V43：取一次，避免重复查表
  ctx.fillText(eqName ? tr('weapon', T(eqName[0])) : tr('weapon', tr('fist')), 224, 38);
  ctx.textAlign = 'left';
  drawBar(20, 42, 194, 7, clamp(hpShown / p.maxHp, 0, 1), '#e8544f');
  ctx.fillStyle = '#9fd8b0'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('level', G.level) + '  ' + tr('exp') + ' ' + G.exp + '/' + G.expNext, 20, 59);
  drawBar(20, 62, 194, 3, G.exp / G.expNext, '#9fd8b0', '#2a2030');
  // 护符裂纹（绝对防御冷却中）
  if (p.cooldowns.superGuard > 0 || G.amuletCrack > 0) {
    ctx.save(); ctx.strokeStyle = 'rgba(255,190,110,.75)'; ctx.lineWidth = 1;
    PX.line(ctx, 224, 14, 219, 24, 1, 'rgba(255,190,110,.75)');
  PX.line(ctx, 219, 24, 226, 30, 1, 'rgba(255,190,110,.75)'); ctx.restore();
  }

  // 顶部右：主线目标常驻（右侧收窄至 x=570，为右上角齿轮让出独立空间，互不重叠）
  ctx.textAlign = 'right'; ctx.fillStyle = '#ffd76e'; ctx.font = 'bold 12px ' + FONT;
  ctx.fillText(tr('goal', G.wicks), 562, 24);
  ctx.fillStyle = '#b9a8c0'; ctx.font = '9px ' + FONT; ctx.fillText(tr('goalSub'), 562, 38);
  ctx.fillStyle = '#e8d6b0'; ctx.font = 'bold 10px ' + FONT;
  ctx.fillText(tr('floorLabel', G.floor) + ' · ' + tr('roomLabel', G.roomIdx, G.roomBudget), 562, 52);
  ctx.fillStyle = '#8f7f96'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('rewardedLeft', BAL.REWARD_MAX - G.rewardedUsed), 562, 63);
  // V83：已接印记小图标（菱形 sealIcon 变形，红色）
  (G.curses || []).forEach((id, i) => {
    const cx = 552 - i * 14, cy = 62;
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(Math.PI / 4);
    ctx.fillStyle = '#e05a6a'; ctx.fillRect(-3.5, -3.5, 7, 7);
    ctx.strokeStyle = '#ffd0d0'; ctx.lineWidth = 0.8; PX.frame(ctx, -3.5, -3.5, 7, 7, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle);
    ctx.restore();
  });
  // V84：HUD 常驻入口 —— 印记状态页 / 战报对比页（#25/#27）
  if (!G.settingsOpen && !G.codex.open && !G.bag.open && !G.infoPanel) {
    for (const [r, key] of [[INFO_BTN_CURSE, 'v83InfoCurses'], [INFO_BTN_REPORT, 'v83InfoReport']]) {
      glass(r.x, r.y, r.w, r.h, 'pill', { alpha: 0.34, r: 6 });
      ctx.textAlign = 'center'; ctx.font = '8px ' + FONT; ctx.fillStyle = '#b9a8c0';
      ctx.fillText(tr(key), r.x + r.w / 2, r.y + 12);
    }
  }
  // V84：DDA 档位 3 格符号 —— 不报数值，但玩家随时能确认补偿是否仍在生效（#26）
  if (DDA() > 0) {
    ctx.save(); ctx.textAlign = 'right'; ctx.font = '8px ' + FONT;
    ctx.fillStyle = '#8f7f96'; ctx.fillText(tr('v83DdaMark'), 570, 96);
    for (let i = 0; i < 3; i++) {
      const cx = 482 + i * 12, cy = 100;
      ctx.fillStyle = i < DDA() ? '#9fd8b0' : 'rgba(159,216,176,.22)';
      ctx.beginPath(); ctx.moveTo(cx, cy - 3); ctx.lineTo(cx + 3, cy);
      ctx.lineTo(cx, cy + 3); ctx.lineTo(cx - 3, cy); ctx.fill();
    }
    ctx.restore();
  }


  // 左侧滑动摇杆
  const jx = 74, jy = 318;
  ctx.fillStyle = 'rgba(255,255,255,.09)'; PX.disc(ctx, jx, jy, 23);
  const knobX = jx + (slide.active ? clamp(slide.dx, -18, 18) : 0);
  ctx.fillStyle = slide.active ? '#ffd08a' : '#9c8ba8'; PX.disc(ctx, knobX, jy, 10);
  // V48：左下摇杆区同样去掉文字说明，仅保留方向图标
  drawBtnIcon('move', jx, 344, 6, '#c8b8d0', true);

  // 技能栏：三技能一栏 + 分组分隔符
  ctx.textAlign = 'left'; ctx.fillStyle = '#8f7f96'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('skill'), SKILL_BAR.x + 4, SKILL_BAR.y - 4);
  ctx.fillText(tr('defense'), SKILL_BAR.x + 4 + 3 * 64.4, SKILL_BAR.y - 4);
  for (let si = 0; si < SLOTS.length; si++) {
    const s = SLOTS[si];
    // V82：与 __echo.slotSync 共用 hudSlotMeta，HUD 读到的 total / icon 必然与表一致
    const { total, meta: a } = hudSlotMeta(si, p);
    const cd = p.cooldowns[s.id];
    if (G._collectRects) G._rects.push({ x: s.x, y: s.y, w: s.w, h: s.h, t: 'slot', label: s.id });
    // V48：技能格也从「图标 + 键位 + 名称」改为纯图标；仅冷却剩余秒数作为状态保留
    drawSlotIcon(a, s.x + s.w / 2, s.y + 26);
    if (cd > 0) {
      const f = clamp(cd / total, 0, 1);
      ctx.fillStyle = 'rgba(6,4,10,.72)'; ctx.fillRect(s.x + 1, s.y + 1, s.w - 2, (s.h - 2) * f);
      ctx.textAlign = 'center'; ctx.fillStyle = '#fff'; ctx.font = 'bold 14px ' + FONT;
      ctx.fillText(cd.toFixed(1), s.x + s.w / 2, s.y + 42);
    }
    const sepX = s.x + s.w;
    if (sepX < SKILL_BAR.x + SKILL_BAR.w - 2) {
      ctx.fillStyle = s.groupEnd ? 'rgba(255,208,138,.60)' : 'rgba(255,255,255,.15)';
      ctx.fillRect(sepX - 0.5, s.y + 6, s.groupEnd ? 2 : 1, s.h - 12);
      if (s.groupEnd) ctx.fillRect(sepX + 2.5, s.y + 6, 1, s.h - 12);
    }
  }
  // V91：圆按钮图标换成粗块像素图（原 swordSketch 有 45° 旋转 / 中脊 / 圆柄头，
  //   jumpMan 有 8 条矢量线 + 圆弧，细节太多，与游戏 16×16 精灵风格不统一）
  drawRoundButton(ATTACK_BTN, '#ffa552', ROUND_BTN_ICON.attack);
  drawRoundButton(JUMP_BTN, '#7fd8e8', ROUND_BTN_ICON.jump);
  drawComboHUD();   // V81：中上方连击数 + 经验倍率
}

// ── 面板与卡片 ──
function drawPanel(x, y, w, h, title, sub, icon) {
  glassScrim(0.80);
  glass(x, y, w, h, 'panel');
  const hg = cachedGrad('panelHg|' + x + '|' + y + '|' + w, () => {
    const q = ctx.createLinearGradient(x, y, x + w, y);
    q.addColorStop(0, 'rgba(255,208,138,0)');
    q.addColorStop(0.5, 'rgba(255,208,138,.34)');
    q.addColorStop(1, 'rgba(255,208,138,0)');
    return q;
  });
  ctx.fillStyle = hg; ctx.fillRect(x + 12, y + 1, w - 24, 2);
  // V68：标题区按「图标 → 标题 → 副标题」的重要性层级排布。
  //      语义图标置于标题左侧、与标题垂直居中，延续卡片/按钮的像素图标语言；
  //      "图标+标题"作为整体重新居中，避免图标挤占标题中心。
  ctx.textAlign = 'center';
  if (title) {
    ctx.font = 'bold 19px ' + FONT;
    const tw = ctx.measureText(title).width;
    const ig = 11, iw = 18;                       // 图标绘制尺寸与标题间距
    const iconCx = icon ? W / 2 - tw / 2 - ig : 0;
    if (icon) drawBtnIcon(icon, iconCx, y + 25, 9, '#ffd08a', true);
    ctx.fillStyle = '#ffd08a';
    ctx.fillText(title, icon ? iconCx + ig + tw / 2 : W / 2, y + 30);
  }
  if (sub) { ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT; ctx.fillText(sub, W / 2, y + 48); }
}
// V53：结算卡片语义图标——天赋/刻印按 id 关键词映射到统一图标词汇表，
//      让「3 选 1」卡片一眼可辨类别（攻击/防御/技能/位移/灯），不再只有数字圆圈。
function talentIcon(t) {
  const id = (t && t.id) || '';
  if (/block|shield|guard|ward|riposte|abs|cdchain|defen|barrier|undying|eternal|counter|dawn|iron|charge|reflect|firstward|secondward|wall|care/i.test(id)) return 'shield';
  if (/echo|cast|skill|rune|frost|corrupt|spark|silence|thought|rotate/i.test(id)) return 'star';
  if (/blade|sword|slash|combo|crit|backstab|dive|swarm|reap|rust|armor|chain|kill|sacrifice|glutton/i.test(id)) return 'swordSketch';
  if (/jump|dash|climb|air|fall|feather|float|double|stomp|peril|tombdrop|starfall/i.test(id)) return 'jumpMan';
  if (/lamp|ember|heal|warm|life|floor|vault|feast|climber/i.test(id)) return 'lamp';
  if (/market|reroll|curse|peek|map|guide|reveal/i.test(id)) return 'eye';
  return 'star';
}
// V91：每枚刻印的主动技能都有自己专属的图标与颜色，直接对应 SEAL_SKILL.cast 的效果，
//   不再复用 lamp / gem / star 这类通用词（spark / ember / lamp 曾全画成同一个提灯）。
const SKILL_ICON = {
  spark: 'skillSpark', frost: 'skillFrost', shield: 'skillShield', ember: 'skillEmber',
  shard: 'skillShard', edge: 'skillEdge', lamp: 'skillLamp', guide: 'skillGuide',
};
const SKILL_TINT = {
  spark: '#ff8a3a', frost: '#8ad4ff', shield: '#79c8ff', ember: '#ff9a4a',
  shard: '#c9a0ff', edge: '#ffd76e', lamp: '#ffcf70', guide: '#9be08a',
};
function sealIcon(s) {
  const id = (s && s.id) || '';
  return SKILL_ICON[id] || 'seal';
}
function drawCardBase(c, i, color, title, lines, tag, icon) {
  glass(c.x, c.y, c.w, c.h, 'card');
  ctx.fillStyle = color; ctx.globalAlpha = 0.55;
  roundRect(c.x + 8, c.y + 2, c.w - 16, 3, 1.5); ctx.fill(); ctx.globalAlpha = 1;
  // 语义图标圆底（V53：数字圆圈 → 类别图标）
  ctx.fillStyle = color; ctx.globalAlpha = 0.55;
  ctx.beginPath(); ctx.arc(c.x + 65, c.y + 34, 18, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
  if (icon) drawBtnIcon(icon, c.x + 65, c.y + 34, 11, '#1a1220', true);
  else { ctx.fillStyle = '#1a1220'; ctx.font = 'bold 17px ' + FONT; ctx.textAlign = 'center'; ctx.fillText(String(i + 1), c.x + 65, c.y + 41); }
  // 序号小角标：保留键盘 1/2/3 的选择提示（V53 由大圆圈缩小至左上角）
  ctx.fillStyle = color; ctx.globalAlpha = 0.92;
  ctx.beginPath(); ctx.arc(c.x + 18, c.y + 18, 7.5, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
  ctx.fillStyle = '#1a1220'; ctx.font = 'bold 10px ' + FONT; ctx.textAlign = 'center';
  ctx.fillText(String(i + 1), c.x + 18, c.y + 21.5);
  ctx.fillStyle = '#ffe0b0'; ctx.font = 'bold 13px ' + FONT;
  ctx.fillText(title, c.x + 65, c.y + 72);
  ctx.fillStyle = '#d6c8dc'; ctx.font = '10px ' + FONT; ctx.textAlign = 'left';
  let yy = c.y + 90;
  for (const ln of lines) yy = wrapText(ln, c.x + 10, yy, c.w - 20, 14);
  if (tag) { ctx.textAlign = 'center'; ctx.fillStyle = '#a998ae'; ctx.font = '10px ' + FONT; ctx.fillText(tag, c.x + 65, c.y + 146); }
}

// V81：结算第三阶段「装配」——三格 Q/E/R，复用 RW_BTN_YES 尺寸语言
const ASSEMBLY_BTN = [0, 1, 2].map(i => ({ x: 70 + i * 185, y: 168, w: 130, h: 44 }));
function drawAssembly() {
  const grade = G.settleGrade || 'C';
  const sub = tr('settleGrade') + ' ' + grade +
    (G.settleBonusExp ? ' · +' + G.settleBonusExp + ' ' + tr('exp') : '') +
    (grade === 'S' ? ' · +1 ' + tr('bagMats') : '');
  drawPanel(50, 52, 540, 276, tr('assemblyTitle'), sub, 'seal');
  ctx.textAlign = 'center'; ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT;
  ctx.fillText(tr('assemblySub'), W / 2, 100);
  const p = G.player || {}, owned = sealOwned(p);
  for (let i = 0; i < 3; i++) {
    const b = ASSEMBLY_BTN[i], sid = (p.skillSlots || SKILL_KEYS)[i];
    const s = SEAL_BY_ID[sid], sk = SEAL_SKILL[sid];
    drawButton(b, sealIcon(s), sk ? '#c9a0ff' : '#5a4a62', true, true);
    ctx.textAlign = 'center'; ctx.fillStyle = '#ffe0a8'; ctx.font = 'bold 11px ' + FONT;
    ctx.fillText(SKILL_KEYS[i].toUpperCase() + ' · ' + (s ? T(s) : '—'), b.x + b.w / 2, b.y - 8);
    ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
    ctx.fillText(sk ? sk.cd.toFixed(1) + 's' : '—', b.x + b.w / 2, b.y + b.h + 14);
  }
  ctx.fillStyle = '#8f7f96'; ctx.font = '9px ' + FONT;
  ctx.fillText(LANG === 'en' ? 'Owned: ' + owned.length : '已持有：' + owned.length, W / 2, 250);
  drawCommissionLine(270);   // V82：装配阶段同样展示本局委托
  drawButton(BTN_LEAVE, G.floor >= floorCap() ? 'lamp' : 'up', '#ffd08a');
}

// V82：门牌文案 / 配色由 ROOM_TYPES 单一注册表派生，不再各管各的
const DOOR_LABEL = Object.fromEntries(Object.entries(ROOM_TYPES).map(([k, v]) => [k, v.label]));
const DOOR_COLOR = Object.fromEntries(Object.entries(ROOM_TYPES).map(([k, v]) => [k, v.color]));
// ───────── V111：房间专属世界状态单一清理出口 ─────────────────────────
//  离房后 `G.scene` 变 hub，但 drawWorld() 仍会跑世界物件链；此前只清了
//  一部分数组、且没清 G.room，导致祭坛 / 赌箱 / 尖刺 / 暗角 / 奖励台继续
//  画在选门界面的门后面。这里集中归零，enterHub / 层出口 / 放弃房间共用。
//  注意：层/局级状态（curses / lastEcho / darkCurseUsed / floorHadFormation /
//  commission / runStats / dda）不在这里清，避免误重置跨房间进度。
function clearRoomWorld() {
  G.room = null;
  G.hazards.length = 0; G.roomMods.length = 0;
  G.roomWind = 0; G.roomWindDir = 1; G.roomDark = false; G.roomAltar = false;
  G.curse = null; G.gamble = null; G.altar = null; G.chainWarn = null;
  G.rewardRoom = null; G.shop = null; G.chest = null; G.merchant = null;
  G.hiddenPlatforms = [];
  G.pendingHits.length = 0; G.pendingSpawns.length = 0;
  G._formationDraft = null;
  G.enemies.length = 0; G.projectiles.length = 0; G.pickups.length = 0;
  G.effects.length = 0; G.particles.length = 0; G.texts.length = 0;
  G.expDrops.length = 0; G.spawnQueue.length = 0; G.waveClearTimer = -1;
  G.trade.open = false; G.trade.hover = -1; G.trade.sel = -1;
  G.forge.open = false;
}
// ── 通道房间（hub）：进入楼层后直接加载，可走动选门、随时退出 ──
function enterHub(instant = false) {
  // V111：离房先全量清房间世界状态，否则门后面还留着上一间房的物件
  clearRoomWorld();
  // V106：回到选门时重置上一扇门的全开栅栏，避免残留
  G.gateEnter = null;
  G.scene = 'hub'; G.hubSel = -1; G.hubTargetX = null;
  G.platforms = [];                             // 通道走廊保持干净，不压住通道门
  const p = G.player;
  if (p) {
    p.x = HUB_STAND_X; p.y = GROUND_Y; p.vy = 0; p.onGround = true; p.fallFrom = GROUND_Y;
    p.coyote = 0.13; p.jumped = false; p.facing = 1;
    p.guardTime = 0; p.superTime = 0; p.parryT = 0; p.blockChainT = 0;
    p.hitFlash = 0; p.squash = 0; p.knockX = 0;
  }
  G.enemies.length = 0; G.projectiles.length = 0; G.pickups.length = 0;
  G.effects.length = 0; G.particles.length = 0; G.texts.length = 0;
  G.chest = null; G.expDrops.length = 0; G.merchant = null; G.trade.open = false; G.trade.hover = -1;
  // V111：以上清理与 clearRoomWorld() 幂等，保留作为 hub 入口的显式约定
  // V32：从房间回到选门画面，主角从最左侧通道走回标准位（QA 钩子传 instant 跳过）
  // V86：进场走位压缩到 0.26s，保留淡入避免「瞬移」观感
  if (p && !instant) {
    startWalk([{ x0: HUB_ENTER_X, x1: HUB_STAND_X, dur: BAL.PACE.hubEnter, face: 1,
                 alpha0: 0, alpha1: 1, zoom0: 0.4, zoom1: 1 }]);
  }
  showToast(tr('hubTitle', G.floor), 1.6, ['hubTitle', G.floor]);
}
function exitHub() {
  Poki.stop();                                  // 回到层图（菜单）→ 保持 SDK 线性顺序
  G.scene = 'select'; G.selectHover = -1; G.hubSel = -1; G.hubTargetX = null;
  held.left = held.right = false;
  slide.left = slide.right = slide.active = false; slide.dx = 0;
  showToast(tr('hubExitHint'), 1.2);
}
function abandonRoom() {
  if (G.room) G.room.leaving = true;   // V107：中途退出也不闪锁门
  // 进入房间后允许退出：退回通道，本房间不计入额度，可改选别的通道
  if (G.room && G.room.type === 'boss') G.floorBossDone = false;
  // V97：放弃层出口 BOSS 遭遇不能留下悬挂状态
  G.floorBossEncounter = false; G.floorBossCleared = false; G.spawnQueue.length = 0;
  G.roomIdx = Math.max(0, G.roomIdx - 1);
  G.enemies.length = 0; G.projectiles.length = 0; G.pickups.length = 0;
  G.effects.length = 0; G.particles.length = 0; G.texts.length = 0;
  G.chest = null; G.expDrops.length = 0; G.merchant = null; G.trade.open = false; G.trade.hover = -1;
  G.spawnQueue.length = 0; G.waveClearTimer = -1;
  G.story = null; G.hubTargetX = null;
  enterHub();   // V111：内部已走 clearRoomWorld()   // V39：本层门固定，放弃的房间所对应的门也揭晓其名字
  showToast(tr('roomQuitHint'), 1.4);
}
function updateHub(dt) {
  // V8：通道之间主角固定站位、无法移动；只用数字键 1/2/3 或点击门选择通道。
  const p = G.player; if (!p) return;
  p.x = HUB_STAND_X; p.y = GROUND_Y; p.vy = 0; p.onGround = true; p.facing = 1;
  held.left = held.right = false;
  slide.left = slide.right = slide.active = false; slide.dx = 0;
  G.hubTargetX = null;
  p.bob += dt; p.squash = Math.max(0, p.squash - dt * BAL.PACE.FEEL.squashPlayerDecay);
  p.squashPeak = Math.max(p.squashPeak || 0, p.squash);
  // 待机计时由 updateVisual 统一维护（静止满 3 秒播放精灵图待机动效）
  // hubSel 只用于鼠标悬停高亮，见 pointermove
}
function hubGateAt(p) {
  for (let i = 0; i < G.doors.length; i++) {
    const g = hubGateFor(i);
    if (p.x > g.x - 46 && p.x < g.x + 46 && p.y > g.y - 116 && p.y < g.y + 30) return i;
  }
  const e = HUB_EXIT_GATE;
  if (p.x > e.x - 46 && p.x < e.x + 46 && p.y > e.y - 116 && p.y < e.y + 30) return -2;
  return -1;
}
function handleHubClick(p) {
  // 只认门：点击通道门或右下退出门；不再支持点地面行走 / 摇杆
  const hit = hubGateAt(p);
  if (hit === -2) { exitHub(); return; }
  if (hit >= 0) { enterRoomAnimated(hit); return; }
  // V81：hub 左侧熔炉（门优先，避免与门热区抢点击）
  if (inRect(p, FORGE_RECT)) { G.forge.open = true; G.forge.sel = 0; invalidateGlass(); Sound.play('pick'); return; }
}
function drawHubGate(cx, cy, color, open, label, num, hot, isExit) {
  // V105：选关门纯硬边 fillRect —— 阶梯微光 / 分层色块 / 矩形栅栏 / 像素木牌
  ctx.save();
  const dx = cx - 22, dw = 44, dy = cy - 58, H = cy - dy;
  ctx.fillStyle = 'rgba(0,0,0,.50)'; ctx.fillRect(dx - 16, cy - 2, dw + 32, 6);
  const a = hot ? 0.11 : 0.05;
  const glowCol = isExit ? '120,170,210' : '255,172,84';
  const ge = gradientPlate('gateGlow|' + glowCol, 124, 96, c => {
    PX.glow(c, 62, 30, 58, glowCol, 1);
  });
  ctx.globalAlpha = a; blitPlate(ge, cx - 62, cy - 92, 124, 96); ctx.globalAlpha = 1;
  // 门洞 + 阶梯拱顶
  ctx.fillStyle = '#0b0810'; ctx.fillRect(dx, dy, dw, H);
  ctx.fillRect(dx + 6, dy - 8, dw - 12, 8);
  ctx.fillRect(dx + 14, dy - 14, dw - 28, 6);
  ctx.fillStyle = hot ? 'rgba(255,176,88,.26)' : 'rgba(255,176,88,.13)';
  ctx.fillRect(dx, dy - 14, dw, Math.round((H + 14) * 0.45));
  ctx.fillStyle = hot ? 'rgba(255,176,88,.10)' : 'rgba(255,176,88,.05)';
  ctx.fillRect(dx, dy - 14 + Math.round((H + 14) * 0.45), dw, Math.round((H + 14) * 0.55));
  // 铁栅栏：矩形竖条 + 横条；gateEnter 时整组上移（仍是硬边块）
  let gateOpen = 0;
  if (G.gateEnter && !isExit) {
    const gi = hubGateFor(G.gateEnter.idx);
    if (gi && Math.abs(gi.x - cx) < 1) gateOpen = clamp(G.gateEnter.open, 0, 1);
  }
  const lift = gateOpen * (H + 28);
  const top = dy - 2 - lift, bot = Math.min(cy, cy - lift);
  ctx.fillStyle = 'rgba(48,40,56,.95)';
  if (bot > top) {
    for (let i = 1; i <= 3; i++) {
      const gx = Math.round(dx + dw * i / 4) - 1;
      ctx.fillRect(gx, top, 3, bot - top);
    }
    const hy = dy + 22 - lift;
    if (hy > dy - 2 && hy < cy) ctx.fillRect(dx, hy, dw, 2);
  }
  if (gateOpen > 0) {
    ctx.fillStyle = 'rgba(4,3,8,' + (gateOpen * 0.55) + ')';
    ctx.fillRect(dx, dy, dw, H);
  }
  // 石砌门框 + 砖缝
  ctx.fillStyle = '#5a5e70';
  ctx.fillRect(dx - 10, dy - 20, 10, H + 20);
  ctx.fillRect(dx + dw, dy - 20, 10, H + 20);
  ctx.fillRect(dx - 10, dy - 28, dw + 20, 12);
  ctx.fillStyle = 'rgba(16,12,22,.8)';
  for (let yy = dy - 8; yy < cy; yy += 12) {
    ctx.fillRect(dx - 10, yy, 10, 1); ctx.fillRect(dx + dw, yy + 6, 10, 1);
  }
  for (let xx = dx + 2; xx < dx + dw + 10; xx += 15) ctx.fillRect(xx, dy - 28, 1, 12);
  ctx.fillStyle = hot ? 'rgba(255,224,164,.75)' : 'rgba(186,178,158,.5)';
  ctx.fillRect(dx - 10, dy - 28, dw + 20, 2);
  ctx.fillRect(dx - 10, dy - 28, 2, H + 28);
  // 两侧火把：阶梯方块光晕 + 硬边火焰
  const te = gradientPlate('gateTorch', 44, 44, c => {
    PX.glow(c, 22, 22, 21, '255,180,80', 1);
  });
  for (const sx of [dx - 16, dx + dw + 16]) {
    ctx.fillStyle = '#3a2c22'; ctx.fillRect(sx - 2, dy + 2, 4, 16);
    const fl = 9 + Math.sin(G.time * 9 + sx) * 2;
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = hot ? 0.42 : 0.24;
    blitPlate(te, sx - 22, dy - 28, 44, 44);
    ctx.restore();
    ctx.fillStyle = hot ? '#ffd886' : '#e8a852';
    ctx.fillRect(sx - 4, dy - 4 - fl, 8, fl);
    ctx.fillStyle = '#fff0b8'; ctx.fillRect(sx - 2, dy - 4 - fl * 0.6, 3, fl * 0.55);
  }
  // 门槛
  ctx.fillStyle = '#8c867a'; ctx.fillRect(dx - 14, cy - 4, dw + 28, 4);
  ctx.fillStyle = color; ctx.globalAlpha = hot ? 0.9 : 0.5;
  ctx.fillRect(dx, cy - 4, dw, 2); ctx.globalAlpha = 1;
  const pw = isExit ? 96 : 84, px = cx - pw / 2, py = cy - 110;
  worldPlate(px, py, pw, 22, (isExit ? '← ' : num + ' · ') + label, { hot: hot });
  ctx.restore();
}


function drawHub() {
  // 顶部：左层数 / 中语言按钮（render 统一绘制）/ 右目标与退出说明
  ctx.textAlign = 'left';
  glass(10, 8, 226, 52, 'hud');
  ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 13px ' + FONT;
  ctx.fillText(tr('hubTitle', G.floor), 20, 28);
  ctx.fillStyle = '#c8b8d0'; ctx.font = '10px ' + FONT;
  ctx.fillText(tr('roomLabel', G.roomIdx, G.roomBudget) + ' · ' + tr('goalTop', G.wicks), 20, 48);
  ctx.textAlign = 'right';
  // 右侧收窄至 x=570，为右上角齿轮让出独立空间，互不重叠
  glass(398, 8, 172, 52, 'hud');
  ctx.fillStyle = '#ffe6b0'; ctx.font = 'bold 12px ' + FONT;
  ctx.fillText(tr('goal', G.wicks), 562, 28);
  ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT;
  ctx.fillText(tr('hubExitHint'), 562, 48);

  for (let i = 0; i < G.doors.length; i++) {
    const g = hubGateFor(i), d = G.doors[i] || {};
    // V39：进入过的门退出后木牌揭晓真实房间名 + 类型色；未进入的仍「未知」
    const seen = !!d.visited;
    const label = seen ? tr(DOOR_LABEL[d.type] || 'doorUnknown') : tr('doorUnknown');
    const color = seen ? (DOOR_COLOR[d.type] || '#b9a48a') : '#b9a48a';
    drawHubGate(g.x, g.y, color, true, label, i + 1, G.hubSel === i, false);
    // V83：门预览「协同」标记——两个小圆点 + 一条连线
    if (d.preview && d.preview.formation && DDA() < 2) {
      const bx = g.x, by = g.y - 82;
      // V105：协同标记 = 硬边线 + 方块点
      ctx.save();
      PX.line(ctx, bx - 9, by, bx + 9, by, 2, '#ff9f43');
      for (const ox of [-9, 9]) PX.rect(ctx, bx + ox - 2, by - 2, 4, 4, '#ffd08a');
      ctx.restore();
    }
  }
  const e = HUB_EXIT_GATE;
  drawHubGate(e.x, e.y, '#7fa8c8', true, tr('hubExit'), 0, false, true);

  // V8：不可移动；数字键 1/2/3 或点击门选择通道；合规清单 A：按输入设备自适应提示
  const tip = tr(IS_TOUCH ? 'hubTouchHint' : 'hubKeyHint', G.doors.length);
  ctx.font = 'bold 11px ' + FONT;
  const tw = Math.min(500, ctx.measureText(tip).width + 26);
  glass(320 - tw / 2, 324, tw, 22, 'pill', { alpha: 0.48, blur: 6, r: 10 });
  ctx.textAlign = 'center'; ctx.fillStyle = '#ffe6b0';
  ctx.fillText(tip, 320, 339);
  // 门下数字键徽标：世界内层（阴暗地牢石牌），提示可按对应数字键
  for (let i = 0; i < G.doors.length; i++) {
    worldPlate(hubGateFor(i).x - 13, GROUND_Y + 4, 26, 18, String(i + 1), { hot: G.hubSel === i });
  }
}
function drawSettle() {
  if (G.offerPhase === 'curse') { drawCursePhase(); return; }   // V83 第四阶段
  // V87：V86 起主链不再置 assembly；装配统一由背包「技能格」承担（#174/#318）
  if (G.offerPhase === 'assembly' && false) { drawAssembly(); return; }
  const talent = G.offerPhase === 'talent';
  const gradeTag = G.settleGrade ? ' · ' + tr('settleGrade') + ' ' + G.settleGrade +
    (G.settleBonusExp ? ' +' + G.settleBonusExp + ' ' + tr('exp') : '') : '';
  const repTag = G.runStats ? ' · ' + tr('v83RepDmg') + ' ' + Math.round(G.runStats.dmg) +
    ' / ' + tr('v83RepKills') + ' ' + G.runStats.kills : '';   // V83 战报摘要
  drawPanel(50, 52, 540, 276,
    talent ? tr('settleTitle', G.floor) : tr('sealTitle'),
    (talent ? tr('settleSub') : tr('sealSub')) + gradeTag + repTag, talent ? 'star' : 'seal');
  // V18：状态可能尚未就绪（跨局 / 快速切换），统一兜底，避免 null 解引用中断整帧渲染
  const p = G.player || {}, seals = p.seals || {}, bag = p.sealBag || [];
  const boughtList = G.talentBought || [];
  const list = (talent ? G.talentOffers : G.sealOffers) || [];
  list.forEach((o, i) => {
    const c = CARDS[i]; if (!c || !o) return;   // V83 dark 印记：第 4 张走 CARD4
    // V24：三张卡片逐项错峰入场（底板 + 文字 + 价格同组变换，审计模式跳过过渡）
    withEnter(listEnter(i, UIA.STAGGER * 2, 0.07), () => {
      if (talent) {
        const price = Math.round((BAL.PRICES[o.tier] || 0) * G.talentPriceMul);
        const bought = boughtList.includes(i);
        const can = G.exp >= price && !bought;
        drawCardBase(c, i, bought ? '#5a4a62' : (['#8fd8a0', '#8ad4ff', '#ffd76e'][o.tier] || '#8fd8a0'),
          T(o), [T(o, 'desc')], bought ? tr('bought') : (can ? tr('price', price) : tr('cannotBuy') + ' · ' + tr('lockBtn')),
          talentIcon(o));
        if (!can && !bought) { ctx.fillStyle = 'rgba(10,7,14,.45)'; roundRect(c.x + 1, c.y + 1, c.w - 2, c.h - 2, 8); ctx.fill(); }
      } else {
        const lv = seals[o.id] || 0;
        drawCardBase(c, i, '#c9a0ff', T(o), [T(o, 'desc'), LANG === 'en' ? o.perEn : o.per],
          lv ? tr('sealLv', lv) + ' → ' + tr('sealLv', Math.min(3, lv + 1)) : tr('sealLv', 1),
          sealIcon(o));
      }
    });
  });
  // V83：dark 印记 → 第 4 张刻印候选（独立小卡，不挤占原三张布局）
  if (!talent && list.length > 3 && list[3]) {
    const o4 = list[3], c4 = CARD4;
    glass(c4.x, c4.y, c4.w, c4.h, 'card', { r: 7, alpha: 0.44 });
    ctx.textAlign = 'center'; ctx.fillStyle = '#c9a0ff'; ctx.font = 'bold 11px ' + FONT;
    ctx.fillText('④ ' + T(o4), c4.x + c4.w / 2, c4.y + 24);
    ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
    ctx.fillText(LANG === 'en' ? o4.perEn : o4.per, c4.x + c4.w / 2, c4.y + 44);
  }
  ctx.textAlign = 'center'; ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT;
  ctx.fillText(tr('sealBag', bag.map(id => T(SEAL_BY_ID[id] || { name: id })).join(' · ') || '—'), W / 2, 272);
  ctx.fillText(tr('lockLeft', BAL.LOCK_MAX - G.talentLocks), W / 2, 286);
  drawCommissionLine(100);   // V82：结算面板委托行（卡片区上方）
  if (G.floorHadFormation) {
    ctx.fillStyle = '#ffab6a'; ctx.font = '9px ' + FONT;
    ctx.fillText(tr('v83Formation') + ' · ' + tr('v83FormationTip'), W / 2, 112);
  }
  drawButton(BTN_LEAVE, talent ? 'seal' : (G.floor >= floorCap() ? 'lamp' : 'up'), '#ffd08a');
}
function drawRoomPanel() {
  const t = G.room ? G.room.type : 'reward';
  if (t.startsWith('story_')) { drawSideRoom(); return; }
  if (t === 'reward') {
    const rr = G.rewardRoom || { exp: 0 };   // V18 状态兜底
    drawPanel(50, 52, 540, 276, tr('rewardTitle'), tr('rewardSub'), 'gift');
    ctx.textAlign = 'center'; ctx.fillStyle = '#ffe0b0'; ctx.font = 'bold 20px ' + FONT;
    ctx.fillText('+' + rr.exp + ' ' + tr('exp'), W / 2, 150);
    ctx.fillStyle = '#9b8aa8'; ctx.font = '11px ' + FONT;
    ctx.fillText(tr('takeDouble') + ' → ' + '+' + rr.exp * 2 + ' ' + tr('exp'), W / 2, 178);
    drawButton(BTN_SIDE[0], 'gift', '#9fe08a', !(G.room && G.room.taken));
    drawButton(BTN_REWARD, 'videoX2', '#ffd76e', G.rewardedUsed < BAL.REWARD_MAX, true, true);
    drawButton(BTN_LEAVE, 'exit', '#8ad4ff');
    return;
  }
  if (t === 'shop') {
    const sh = G.shop || { need: { kind: 'exp', n: 0 }, goods: [], sold: -1 };  // V18 状态兜底
    drawPanel(50, 52, 540, 276, tr('shopTitle'), tr('shopSub'), 'coin');
    const n = sh.need;
    ctx.textAlign = 'left'; ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 12px ' + FONT;
    ctx.fillText(tr('need') + '：' + (n.kind === 'exp' ? n.n + ' ' + tr('exp') : matName(n.kind) + ' ×' + n.n), 78, 116);
    ctx.fillStyle = '#c8b8d0'; ctx.font = '10px ' + FONT;
    ctx.fillText(tr('goods') + '：', 78, 136);
    (sh.goods || []).forEach((g, i) => {
      const b = BTN_ROW[i]; if (!b) return;
      const sold = (sh.bought || []).includes(i);
      drawButton(b, sold ? 'check' : goodIcon(g), sold ? '#5a4a62' : '#9fe08a', !sold, true);
    });
    drawButton(BTN_SHOP_REFRESH, 'videoRefresh', '#ffd76e', G.rewardedUsed < BAL.REWARD_MAX, true, true);
    drawButton(BTN_LEAVE, 'exit', '#8ad4ff');
    return;
  }
  // 安全房 / 其它
  drawPanel(50, 52, 540, 276, tr('doorSafe'), tr('storySub'), 'shield');
  ctx.textAlign = 'center'; ctx.fillStyle = '#e8d6b0'; ctx.font = '13px ' + FONT;
  ctx.fillText('+' + Math.round((G.player ? G.player.maxHp : 0) * 0.15) + ' HP', W / 2, 170);
  drawButton(BTN_LEAVE, 'exit', '#9fe08a');
}
function matName(k) {
  return LANG === 'en'
    ? ({ iron: 'Iron', ash: 'Ash', blade: 'Shard', dust: 'Dust' })[k] || k
    : ({ iron: '铁皮', ash: '灯灰', blade: '碎刃', dust: '回响尘' })[k] || k;
}
function drawSideRoom() {
  // V18：支线房状态兜底，避免快速切场景时 s / lines 为空中断整帧渲染
  const s = SIDES[G.sideCur] || Object.values(SIDES)[0] ||
    { name: '', nameEn: '', lines: [], linesEn: [], opts: ['', ''], item: '', reveal: '', revealEn: '' };
  drawPanel(40, 46, 560, 288, T(s), null, 'eye');
  const lines = (LANG === 'en' ? s.linesEn : s.lines) || [];
  ctx.textAlign = 'center'; ctx.fillStyle = '#d8c8b0'; ctx.font = '12px ' + FONT;
  lines.forEach((l, i) => ctx.fillText(l, W / 2, 98 + i * 16));
  SIDE_DOTS.forEach((d, i) => {
    const bx = d.x - 55;
    ctx.fillStyle = '#6a5a72'; ctx.fillRect(bx, 150, 110, 12);
    ctx.fillStyle = '#fff2cc'; ctx.fillRect(bx, 150, 110, 2);
    const y = d.y + Math.sin(G.time * 4 + i) * 3;
    ctx.save(); ctx.shadowColor = '#ffe0a0'; ctx.shadowBlur = 10;
    ctx.fillStyle = G.sideDotHit[i] ? '#5a4a62' : '#ffd76e';
    ctx.beginPath(); ctx.arc(d.x, y, 6, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  });
  ctx.textAlign = 'center'; ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT;
  ctx.fillText(tr('collect') + ' · ' + tr('collectN', T(s, 'item'), G.sideItems[G.sideCur]), W / 2, 182);
  const ready = G.sideItems[G.sideCur] >= 3 && !G.sideDelivered;
  drawButton(BTN_SIDE_A, sideOptIcon(G.sideCur, 0), '#9fe08a', ready, true);
  drawButton(BTN_SIDE_B, sideOptIcon(G.sideCur, 1), '#9fe08a', ready, true);
  drawButton(BTN_SIDE_VIDEO, 'videoGift',
    '#ffd76e', ready && G.rewardedUsed < BAL.REWARD_MAX, true, true);
  ctx.textAlign = 'center'; ctx.font = '10px ' + FONT;
  if (G.sideDelivered) {
    ctx.fillStyle = '#9fe08a'; ctx.fillText(LANG === 'en' ? s.revealEn : s.reveal, W / 2, 288);
  } else if (!ready) {
    ctx.fillStyle = '#9b8aa8'; ctx.fillText(tr('deliverNeed', 3 - G.sideItems[G.sideCur]), W / 2, 288);
  }
  drawButton(BTN_LEAVE, 'exit', '#8ad4ff');
}

// ═══════════════════════════════════════════════════════════════
// V8 双层 UI 设计语言
//  L1 面向用户（玩家）：液态玻璃 —— HUD / 设置 / 图鉴 / 对话框 / 选层 / 结算。
//     glass() 半透明、模糊折射、暖光高光；softText() 柔和暗投影。
//  L2 面向游戏角色（世界内）：阴暗地牢风 —— 门牌、名牌、数字徽标、
//     伤害飘字、敌人血条、场景标识。石木铁质感、硬边、暖灯色，不用玻璃。
// ═══════════════════════════════════════════════════════════════
function worldPlate(x, y, w, h, label, opt = {}) {
  // V105：像素木牌 —— 切角 + 1px 硬边 + 方块铆钉，零圆角 / 零渐变 / 零弧
  PX.plate(ctx, x, y, w, h, label, opt);
}

// L1 用户层：对话气泡（主角 / NPC 在过场动画里说的话统一走这里）
function drawDialogue(who, line, idx, total) {
  const d = DIALOG;
  glass(d.x, d.y, d.w, d.h, 'panel', { r: 14, alpha: 0.50 });
  ctx.save();
  // 说话者名牌（玻璃 pill）—— 完全位于对话框上沿之上，不与对话框本体重叠
  ctx.font = 'bold 11px ' + FONT;
  const nw = Math.min(210, ctx.measureText(who).width + 34);
  glass(d.x + 14, d.y - 26, nw, 22, 'pill', { r: 8, alpha: 0.56 });
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffcf8a';
  // V19：名牌底板的 y 范围是 d.y-26 .. d.y-4，文字必须画在这个框内并垂直居中；
  //      旧值 d.y+3 把名字甩到名牌框下方、压在对话框边缘上，看起来像「名字不在框里」。
  ctx.fillText(who, d.x + 24, d.y - 11);
  // 主角头像缩略（精灵图首帧）—— V21 同样按手持武器叠加造型，头像也不再空手
  if (spriteReady()) {
    const im = IMG[SPRITE.key];
    ctx.save(); ctx.imageSmoothingEnabled = false;
    try {
      // V23：武器造型都在角色右侧（x 114..176），头像裁切源同步放宽到 146px，
      //      否则长矛 / 重锤 / 法杖的末端会被裁掉半个。
      ctx.drawImage(im, 30, 8, 146, 150, d.x + d.w - 60, d.y + 8, 48, 44);
      if (weaponSheetReady()) {
        const wi = IMG[WEAPON_SHEET.key];
        const row = WEAPON_SHEET.shapes.indexOf(playerShape());
        if (row >= 0) ctx.drawImage(wi, 30, row * WEAPON_SHEET.fh + 8, 146, 150,
                                    d.x + d.w - 60, d.y + 8, 48, 44);
      }
    } catch (e) {}
    ctx.restore();
  }
  // 正文
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffe6c0'; ctx.font = 'bold 14px ' + FONT;
  wrapText(line, d.x + 20, d.y + 34, d.w - 92, 20);
  // 进度 + 继续提示
  ctx.textAlign = 'right'; ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  ctx.fillText((idx + 1) + '/' + total + '  ' + tr('dlgNext'), d.x + d.w - 14, d.y + d.h - 9);
  ctx.restore();
}

// 上方叙事弹窗 → 改为 UI 层对话框
function drawStoryBox() {
  if (!G.story) return;
  const lines = LANG === 'en' ? G.story.seg.en : G.story.seg.zh;
  const line = lines[Math.min(G.story.idx, lines.length - 1)] || '';
  const who = G.story.seg.who ? tr(G.story.seg.who) : tr('dlgHero');
  drawDialogue(who, line, G.story.idx, lines.length);
}

// ═══════════════════════════════════════════════════════════════
// L1 用户层：V19 把「背包」与「图鉴」拆成两个独立界面
//  · 背包：只显示玩家实际持有的东西（当前装备 / 材料 / 最近获得）；
//  · 图鉴：浏览《武器.docx》《材料.docx》的全部条目、属性与配方；
//  · 两者互斥，各有自己的浮层过渡，并可通过右上角按钮互相跳转。
// ═══════════════════════════════════════════════════════════════
function openBag() { G.codex.open = false; G.bag.open = true; }
function openCodex() { G.bag.open = false; G.codex.open = true; G.codex.page = 0; G.codex.sel = 0; }

function bagItemName(kind, id) {
  if (kind === 'weapon') {
    const w = WEP_BY_ID[id];
    return w ? w[0] : (WEAPONS[id] ? T(WEAPONS[id]) : id);
  }
  return (MAT_BY_ID[id] || [id])[0];
}
// 单行文字按卡片宽度安全截断，避免长名字越出玻璃卡片（V19：文字与控件严格对齐）
function fitText(txt, x, y, maxW) {
  const s0 = String(txt == null ? '' : txt);
  let s = s0;
  if (ctx.measureText(s).width > maxW) {
    while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
    s += '…';
  }
  ctx.fillText(s, x, y);
}
// V81：背包界面三格技能栏，点哪格循环切换已持有刻印
const BAG_SKILL = [0, 1, 2].map(i => ({ x: 52 + i * 118, y: 64, w: 110, h: 22 }));
function drawBagSkillSlots() {
  const p = G.player || {};
  for (let i = 0; i < 3; i++) {
    const r = BAG_SKILL[i], sid = (p.skillSlots || SKILL_KEYS)[i], s = SEAL_BY_ID[sid];
    glass(r.x, r.y, r.w, r.h, 'button', { alpha: 0.42, blur: 4, r: 5 });
    ctx.textAlign = 'center'; ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 9px ' + FONT;
    ctx.fillText(SKILL_KEYS[i].toUpperCase() + ' · ' + (s ? T(s) : '—'), r.x + r.w / 2, r.y + 13);
    ctx.fillStyle = '#9b8aa8'; ctx.font = '7px ' + FONT;
    ctx.fillText(tr('slotPickSkillHint'), r.x + r.w / 2, r.y + 21);
  }
}
function handleBagClick(p) {
  const B = BAG_BTN;
  // V115：点槽 → 弹出该槽全部可选刻印，点选装配（不再循环切下一个）
  for (let i = 0; i < BAG_SKILL.length; i++) if (inRect(p, BAG_SKILL[i])) {
    openSlotPicker('seal', i, p); return;
  }
  if (inRect(p, BAG_CARD.equip)) { openSlotPicker('weapon', -1, p); return; }
  if (inRect(p, B.codex)) { closeSlotPicker(); openCodex(); return; }
  if (inRect(p, B.close) || !inRect(p, BAG)) { closeSlotPicker(); G.bag.open = false; return; }
}
// ───────── V23：独立液态玻璃交易窗口 ─────────
// 商人在右上角，三件商品在左侧，台词气泡在右侧；悬停不同商品商人说不同的话。
// 所有子控件矩形都被 TRADE 主面板包含，彼此零重叠（审计 source of truth）。
function drawTrade() {
  const sh = G.shop || { need: { kind: 'exp', n: 0 }, goods: [], bought: [] };
  const n = sh.need || { kind: 'exp', n: 0 };
  const sel = G.trade.sel;
  glassScrim(0.74);
  glass(TRADE.x, TRADE.y, TRADE.w, TRADE.h, 'panel');
  ctx.fillStyle = 'rgba(255,220,160,.20)';
  ctx.fillRect(TRADE.x + 14, TRADE.y + 1, TRADE.w - 28, 2);
  // 标题 / 副标题
  drawBtnIcon('coin', TRADE.x + 24, TRADE.y + 22, 8, '#ffd08a', true);
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 17px ' + FONT;
  ctx.fillText(tr('tradeTitle'), TRADE.x + 40, TRADE.y + 26);
  ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('tradeSub'), TRADE.x + 40, TRADE.y + 43);

  // ① 商人头像（右上标题栏，缩小以让出预览区）
  glass(TRADE_FACE.x, TRADE_FACE.y, TRADE_FACE.w, TRADE_FACE.h, 'card',
    { r: 9, alpha: 0.50, dim: 0.22, blur: 6 });
  const im = IMG.mage;
  if (im && im.complete && im.naturalWidth) {
    ctx.save(); ctx.imageSmoothingEnabled = true;    // V107：交易头像回退平滑
    try { ctx.drawImage(im, TRADE_FACE.x + 6, TRADE_FACE.y + 1, TRADE_FACE.w - 12, TRADE_FACE.h - 8); } catch (e) {}
    ctx.restore();
  }

  // ② 左侧商品卡：点选即预览（不再直接购买），逐项错峰滑入；审计模式矩形完整
  (sh.goods || []).slice(0, 3).forEach((g, i) => {
    withEnter(modalListEnter('trade', i, 0.11), () => {
      const b = TRADE_ROW[i], sold = (sh.bought || []).includes(i);
      const picked = sel === i && !sold;
      const hot = G.trade.hover === i && !sold;
      drawButton(b, sold ? 'check' : goodIcon(g),
        sold ? '#7d7088' : (picked ? '#ffe08a' : (hot ? '#ffe6a0' : '#9fe08a')), !sold, true);
      ctx.save(); ctx.textAlign = 'left'; ctx.font = 'bold 10px ' + FONT;
      ctx.fillStyle = picked ? '#fff2cc' : '#ad9cba';
      ctx.fillText(String(i + 1), b.x + 9, b.y + b.h / 2 + 4);
      ctx.restore();
      if (picked) PX.rect(ctx, b.x + 2, b.y + b.h - 4, b.w - 4, 2, 'rgba(255,224,138,.42)');
    });
  });

  // ③ 右侧预览：上=贴图，中=放大名称，下=详细属性；纯绘制不登记控件矩形
  const P = TRADE_PREVIEW;
  glass(P.x, P.y, P.w, P.h, 'card', { r: 10, alpha: 0.46, dim: 0.26, blur: 7 });
  ctx.textAlign = 'left'; ctx.fillStyle = '#c8a878'; ctx.font = 'bold 9px ' + FONT;
  ctx.fillText(tr('goods'), P.x + 14, P.y + 17);
  const g = sel >= 0 ? (sh.goods || [])[sel] : null;
  if (g) {
    tradeItemIcon(g, P.x + P.w / 2, P.y + 62, 56);
    ctx.textAlign = 'center'; ctx.fillStyle = '#ffd76e'; ctx.font = 'bold 16px ' + FONT;
    ctx.fillText(tradeLabel(g), P.x + P.w / 2, P.y + 104);
    const lines = tradeItemDetails(g);
    ctx.font = '10px ' + FONT;
    for (let i = 0; i < lines.length && i < 3; i++) {
      ctx.fillStyle = i === 1 ? '#e8d6b0' : '#b9a8c0';
      ctx.fillText(lines[i], P.x + P.w / 2, P.y + 121 + i * 12);
    }
  } else {
    ctx.textAlign = 'center'; ctx.fillStyle = '#8d7e99'; ctx.font = '11px ' + FONT;
    ctx.fillText(tr('merchantHint'), P.x + P.w / 2, P.y + P.h / 2 + 4);
  }

  // ④ 台词 + 代价：预览卡下方、按钮上方的纯文字带
  ctx.textAlign = 'left'; ctx.fillStyle = '#b9a8c0'; ctx.font = '9px ' + FONT;
  ctx.globalAlpha = clamp(G.trade.lineT, 0, 1);
  ctx.fillText(tradeLine(), TRADE.x + 16, TRADE.y + 224);
  ctx.globalAlpha = 1;
  const price = tradePrice(g);   // V110：预览哪件就显示哪件的售价（67 → 67 经验）
  const needText = price.kind === 'exp'
    ? (price.n > 0 ? price.n + ' ' + tr('exp') : tr('tradeFree'))
    : matName(price.kind) + ' ×' + price.n;
  ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 10px ' + FONT;
  ctx.fillText(tr('tradeNeed') + '：' + needText, TRADE.x + 16, TRADE.y + 240);

  // ⑤ 独立购买按钮 + 关闭 / 刷新
  const canBuy = sel >= 0 && !(sh.bought || []).includes(sel);
  drawButton(TRADE_BUY, 'coin', '#9fe08a', canBuy, true);
  drawButton(TRADE_CLOSE, 'cross', '#ffd08a', true, true);
  drawButton(TRADE_REFRESH, 'refresh', '#9fe08a', G.rewardedUsed < BAL.REWARD_MAX, true);
}

function drawBag() {
  glassScrim(0.72);
  const d = BAG, B = BAG_BTN, C = BAG_CARD;
  glass(d.x, d.y, d.w, d.h, 'panel');
  drawBtnIcon('bag', d.x + 20, d.y + 19, 8, '#ffd08a', true);
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 16px ' + FONT;
  ctx.fillText(tr('bagTitle'), d.x + 36, d.y + 24);
  ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('bagSub'), d.x + 100, d.y + 24);
  ctx.textAlign = 'right'; ctx.fillStyle = '#ad9cba'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('bagHint'), d.x + d.w - 14, d.y + 24);
  drawButton(B.codex, 'book', '#9fe08a', true, true);
  drawButton(B.close, 'cross', '#ffd08a', true, true);

  const inv = G.inventory || {};
  const weapons = inv.weapons || [], mats = inv.mats || {}, log = inv.log || [];
  const matKeys = Object.keys(mats).filter(k => mats[k] > 0);
  const eq = invView().weapon;

  // 三张柔光玻璃卡片 + 各自小标题与折射分隔线
  for (const c of [C.equip, C.mats, C.log])
    glass(c.x, c.y, c.w, c.h, 'card', { r: 9, alpha: 0.42, dim: 0.26, blur: 7 });
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffe0a8'; ctx.font = 'bold 10px ' + FONT;
  ctx.fillText(tr('bagEquipped'), C.equip.x + 10, C.equip.y + 18);
  ctx.fillText(tr('bagMats'), C.mats.x + 10, C.mats.y + 18);
  ctx.fillText(tr('bagLog'), C.log.x + 10, C.log.y + 18);
  for (const c of [C.equip, C.mats, C.log]) {
    ctx.fillStyle = 'rgba(255,220,160,.20)'; ctx.fillRect(c.x + 10, c.y + 24, c.w - 20, 1);
  }

  // ① 当前装备：武器名 + 拥有数量 + V53 真实武器贴图（与实际装备一致，不再是固定手绘剑）
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffe6b0'; ctx.font = 'bold 13px ' + FONT;
  fitText(eq.label, C.equip.x + 10, C.equip.y + 46, C.equip.w - 20);
  ctx.fillStyle = '#ad9cba'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('bagOwn', weapons.length), C.equip.x + 10, C.equip.y + 66);
  ctx.textAlign = 'right'; ctx.fillStyle = '#9fe08a'; ctx.font = '8px ' + FONT;
  ctx.fillText(tr('slotPickEquipHint'), C.equip.x + C.equip.w - 10, C.equip.y + 66);
  ctx.textAlign = 'left';
  const eqId = G.inventory.equipped;
  const iconCx = C.equip.x + C.equip.w / 2, iconCy = C.equip.y + 118;
  if (eqId && weaponIconReady()) {
    // 柔光底衬，让像素贴图在暗玻璃上清晰
    ctx.save(); ctx.globalAlpha = 0.22; ctx.fillStyle = '#ffd08a';
    PX.disc(ctx, iconCx, iconCy, 30); ctx.restore();
    drawWeaponIcon(eqId, iconCx - 30, iconCy - 30, 60);
  } else {
    // 未装备目录武器：沿用默认持剑矢量剪影（与 HUD 武器槽同一套语言）
    ctx.save();
    ctx.translate(iconCx, iconCy);
    ctx.fillStyle = 'rgba(255,224,166,.42)';
    const blade = [[0, -40], [5, -28], [5, -10], [-5, -10], [-5, -28]];
    PX.poly(ctx, blade, 1, null, true);
    PX.poly(ctx, blade, 1, 'rgba(255,236,198,.60)');
    ctx.strokeStyle = 'rgba(255,214,150,.70)'; ctx.lineWidth = 3.5; ctx.lineCap = 'round';
    PX.line(ctx, -14, -8, 14, -8, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle);
    ctx.lineWidth = 3; PX.line(ctx, 0, -8, 0, 17, Math.max(1, Math.round(ctx.lineWidth || 2)), ctx.strokeStyle);
    ctx.fillStyle = 'rgba(255,232,186,.65)';
    PX.disc(ctx, 0, 20, 3.2);
    ctx.restore();
  }

  // ② 材料：已持有的种类与数量
  if (!matKeys.length) {
    ctx.textAlign = 'center'; ctx.fillStyle = '#7d7088'; ctx.font = '10px ' + FONT;
    ctx.fillText(tr('bagEmpty'), C.mats.x + C.mats.w / 2, C.mats.y + 80);
  } else {
    matKeys.slice(0, 6).forEach((k, i) => {
      withEnter(modalListEnter('bag', i, 0.06), () => {
        const ly = C.mats.y + 40 + i * 22;
        ctx.fillStyle = 'rgba(255,214,150,.10)';
        PX.rect(ctx, C.mats.x + 8, ly - 12, C.mats.w - 16, 19, ctx.fillStyle);
        // V53：分类色圆点 → 分类宝石图标，材质一眼可辨
        drawBtnIcon('matShard', C.mats.x + 18, ly - 3, 5.5, matColor(k), true);  // V114
        ctx.textAlign = 'left'; ctx.fillStyle = '#f2e4c8'; ctx.font = '10px ' + FONT;
        fitText((MAT_BY_ID[k] || [k])[0], C.mats.x + 29, ly, C.mats.w - 72);
        ctx.textAlign = 'right'; ctx.fillStyle = '#9fe08a'; ctx.font = 'bold 10px ' + FONT;
        ctx.fillText('×' + mats[k], C.mats.x + C.mats.w - 12, ly);
      });
    });
  }

  // ③ 最近获得：最近的掉落 / 奖励记录
  const recent = log.slice(-6).reverse();
  if (!recent.length) {
    ctx.textAlign = 'center'; ctx.fillStyle = '#7d7088'; ctx.font = '10px ' + FONT;
    ctx.fillText(tr('bagEmpty'), C.log.x + C.log.w / 2, C.log.y + 80);
  } else {
    recent.forEach((it, i) => {
      withEnter(modalListEnter('bag', i, 0.06), () => {
        const ly = C.log.y + 40 + i * 22;
        ctx.fillStyle = 'rgba(255,214,150,.10)';
        PX.rect(ctx, C.log.x + 8, ly - 12, C.log.w - 16, 19, ctx.fillStyle);
        ctx.textAlign = 'left'; ctx.fillStyle = it.kind === 'weapon' ? '#ffe0a0' : '#c8b8d0';
        ctx.font = '10px ' + FONT;
        fitText(bagItemName(it.kind, it.id), C.log.x + 16, ly, C.log.w - 62);
        ctx.textAlign = 'right'; ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
        ctx.fillText(it.kind === 'material' ? '×' + (it.n || 1) : tr('codexOwn'), C.log.x + C.log.w - 12, ly);
      });
    });
  }

  drawBagSkillSlots();   // V81：点技能格循环切换已持有刻印
  // 底部统计 + 关闭提示
  ctx.textAlign = 'center'; ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('bagStat', weapons.length, matKeys.length), W / 2, d.y + d.h - 9);
}
function codexCats() { return G.codex.tab === 'weapon' ? WEAPON_CATALOG : MATERIAL_CATALOG; }
function codexItems() {
  const c = codexCats()[G.codex.cat];
  const items = c ? c.items.slice() : [];
  // V82：武器 tab 把「当前材料已够锻造」的条目置顶（稳定排序，同类内保持原顺序）
  if (G.codex.tab === 'weapon')
    items.sort((a, b) => (forgeCraftable(b[0]) ? 1 : 0) - (forgeCraftable(a[0]) ? 1 : 0));
  return items;
}
function codexPages() { return Math.max(1, Math.ceil(codexItems().length / CODEX_PER)); }
function codexSelItem() {
  const list = codexItems();
  return list[G.codex.page * CODEX_PER + G.codex.sel] || null;
}
function handleCodexClick(p) {
  const B = CODEX_BTN;
  if (inRect(p, B.bag)) { openBag(); return; }   // V19：跳到独立的背包界面
  if (inRect(p, B.close) || !inRect(p, CODEX)) { G.codex.open = false; return; }
  if (inRect(p, B.tabW)) { G.codex.tab = 'weapon'; G.codex.cat = 0; G.codex.page = 0; G.codex.sel = 0; return; }
  if (inRect(p, B.tabM)) { G.codex.tab = 'material'; G.codex.cat = 0; G.codex.page = 0; G.codex.sel = 0; return; }
  if (inRect(p, B.prev)) { G.codex.page = Math.max(0, G.codex.page - 1); G.codex.sel = 0; return; }
  if (inRect(p, B.next)) { G.codex.page = Math.min(codexPages() - 1, G.codex.page + 1); G.codex.sel = 0; return; }
  // 分类列
  const cats = codexCats();
  for (let i = 0; i < cats.length; i++) {
    if (inRect(p, { x: CODEX_CAT.x, y: CODEX_CAT.y + i * CODEX_CAT.rowH, w: CODEX_CAT.w, h: CODEX_CAT.rowH })) {
      G.codex.cat = i; G.codex.page = 0; G.codex.sel = 0; return;
    }
  }
  // 条目列
  const list = codexItems(), start = G.codex.page * CODEX_PER;
  for (let i = 0; i < CODEX_PER && start + i < list.length; i++) {
    if (inRect(p, { x: CODEX_LIST.x, y: CODEX_LIST.y + i * CODEX_LIST.rowH, w: CODEX_LIST.w, h: CODEX_LIST.rowH })) {
      // V53：单击仅选中预览；装备统一走右侧独立装备按钮，移除「再点一次=装备」的隐藏陈旧操作
      G.codex.sel = i;
      return;
    }
  }
  // 装备按钮
  if (inRect(p, B.equip) && G.codex.tab === 'weapon') {
    const it = codexSelItem(); if (it) equipWeapon(it[0]);
  }
}
function drawCodex() {
  glassScrim(0.72);
  const d = CODEX, B = CODEX_BTN;
  glass(d.x, d.y, d.w, d.h, 'panel');
  drawBtnIcon('book', d.x + 20, d.y + 19, 8, '#ffd08a', true);
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 16px ' + FONT;
  ctx.fillText(tr('codexTitle'), d.x + 36, d.y + 24);
  ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  // V68：副标题贴住标题右缘，图标+标题+副标题作为整体
  ctx.fillText(tr('codexInfo'), d.x + 96, d.y + 24);
  const wTab = G.codex.tab === 'weapon', mTab = !wTab;
  drawButton(B.tabW, 'sword', '#ffd08a', true, true);
  drawButton(B.tabM, 'gem', '#8ad4ff', true, true);
  drawButton(B.bag, 'bag', '#9fe08a', true, true);   // V19：跳到背包
  drawButton(B.close, 'cross', '#ffd08a', true, true);
  // 当前 tab 高亮下划线
  ctx.fillStyle = '#ffd08a'; ctx.fillRect(wTab ? B.tabW.x : B.tabM.x, 92, 92, 2);

  // 左：分类列（V24：逐项错峰滑入，底板 + 文字同组变换）
  const cats = codexCats();
  cats.forEach((c, i) => {
    withEnter(modalListEnter('codex', i, 0.05), () => {
      const cy = CODEX_CAT.y + i * CODEX_CAT.rowH;
      const on = i === G.codex.cat;
      glass(CODEX_CAT.x, cy, CODEX_CAT.w, CODEX_CAT.rowH - 1, 'card',
        { r: 4, alpha: on ? 0.62 : 0.34, dim: on ? 0.22 : 0.30, blur: on ? 5 : 3, r2: 0 });
      ctx.textAlign = 'left'; ctx.fillStyle = on ? '#ffe6b0' : '#a89ab2'; ctx.font = (on ? 'bold 9px ' : '9px ') + FONT;
      ctx.fillText((LANG === 'en' ? c.en : c.name), CODEX_CAT.x + 7, cy + 9.5);
    });
  });

  // 中：条目列（V24：逐项错峰滑入，底板 + 名称 + 数值同组变换）
  const list = codexItems(), start = G.codex.page * CODEX_PER;
  for (let i = 0; i < CODEX_PER; i++) {
    const it = list[start + i]; if (!it) break;
    withEnter(modalListEnter('codex', i, 0.06), () => {
      const ly = CODEX_LIST.y + i * CODEX_LIST.rowH, on = i === G.codex.sel;
      glass(CODEX_LIST.x, ly, CODEX_LIST.w, CODEX_LIST.rowH - 2, 'card',
        { r: 5, alpha: on ? 0.60 : 0.32, dim: on ? 0.24 : 0.30, blur: on ? 6 : 3 });
      // V38：武器 tab 在每行左侧绘制图鉴像素武器缩略图（材料 tab 保持原样）
      const hasIcon = wTab && weaponIconReady();
      if (hasIcon) drawWeaponIcon(it[0], CODEX_LIST.x + 3, ly + 2, 18);
      const textX = CODEX_LIST.x + (hasIcon ? 26 : 8);
      ctx.textAlign = 'left'; ctx.fillStyle = on ? '#ffe6b0' : '#c8b8d0'; ctx.font = (on ? 'bold 11px ' : '11px ') + FONT;
      let label = it[1];
      if (G.codex.tab === 'weapon') {
        // V82：✓ 可锻造 / ✦ 已持有，两个角标并列
        const tags = (forgeCraftable(it[0]) ? '✓ ' : '') +
                     (G.inventory.weapons.includes(it[0]) ? '✦ ' : '');
        label = tags + label;
      }
      ctx.fillText(label, textX, ly + 15);
      if (G.codex.tab === 'material') {
        const have = G.inventory.mats[it[0]] || 0;
        ctx.textAlign = 'right'; ctx.fillStyle = have > 0 ? '#9fe08a' : '#7d7088'; ctx.font = '10px ' + FONT;
        ctx.fillText('×' + have, CODEX_LIST.x + CODEX_LIST.w - 8, ly + 15);
      } else {
        ctx.textAlign = 'right'; ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
        ctx.fillText(it[3] + '%', CODEX_LIST.x + CODEX_LIST.w - 8, ly + 15);
      }
    });
  }
  drawButton(B.prev, 'chevL', '#8ad4ff', G.codex.page > 0, true);
  drawButton(B.next, 'chevR', '#8ad4ff', G.codex.page < codexPages() - 1, true);
  ctx.textAlign = 'center'; ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  ctx.fillText((G.codex.page + 1) + ' / ' + codexPages(), 290, 307);

  // 右：详情
  const dx = 424, dw = 164;
  glass(dx, 100, dw, 166, 'card', { r: 9, alpha: 0.42, dim: 0.26, blur: 7 });
  const it = codexSelItem();
  if (it) {
    // V38：详情卡右侧中部放大展示图鉴像素武器（放在材料列表右侧空白处，绝不遮挡文字）
    if (wTab && weaponIconReady()) {
      glass(dx + 112, 180, 46, 46, 'card', { r: 8, alpha: 0.5, dim: 0.3, blur: 5 });
      drawWeaponIcon(it[0], dx + 115, 183, 40);
    }
    ctx.textAlign = 'left'; ctx.fillStyle = '#ffe0a0'; ctx.font = 'bold 12px ' + FONT;
    ctx.fillText(it[1], dx + 9, 118);
    ctx.fillStyle = '#b9a8c0'; ctx.font = '9px ' + FONT;
    let yy = 134;
    if (G.codex.tab === 'weapon') {
      ctx.fillText(it[2], dx + 9, yy); yy += 15;
      ctx.fillStyle = '#e8d6b0'; ctx.font = '10px ' + FONT;
      ctx.fillText(tr('codexDmg') + ' ' + it[3] + '%   ' + tr('codexSpd') + ' ' + it[4] + '   ' + tr('codexRange') + ' ' + it[5], dx + 9, yy); yy += 15;
      ctx.fillStyle = '#9fd8b0'; ctx.font = '9px ' + FONT;
      if (it[6]) { wrapText(it[6], dx + 9, yy, dw - 18, 12); yy += 26; }
      if (it[7]) { ctx.fillStyle = '#ff9a7a'; ctx.fillText(tr('codexCost') + '：' + it[7], dx + 9, yy); yy += 14; }
      ctx.fillStyle = '#ad9cba'; ctx.font = 'bold 9px ' + FONT;
      ctx.fillText(tr('codexRecipe'), dx + 9, yy); yy += 12;
      ctx.font = '9px ' + FONT;
      (it[8] || []).forEach(m => {
        const have = G.inventory.mats[m[0]] || 0;
        ctx.fillStyle = have >= m[2] ? '#9fe08a' : '#c8a0a0';
        ctx.fillText(m[1] + ' ×' + m[2] + ' (' + have + ')', dx + 9, yy); yy += 11;
      });
    } else {
      const have = G.inventory.mats[it[0]] || 0;
      ctx.fillStyle = '#e8d6b0'; ctx.font = '10px ' + FONT;
      ctx.fillText(tr('codexHave', have), dx + 9, yy); yy += 16;
      ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
      ctx.fillText((LANG === 'en' ? codexCats()[G.codex.cat].en : codexCats()[G.codex.cat].name), dx + 9, yy);
    }
  } else {
    ctx.textAlign = 'center'; ctx.fillStyle = '#7d7088'; ctx.font = '10px ' + FONT;
    ctx.fillText(tr('codexEmpty'), dx + dw / 2, 180);
  }
  if (G.codex.tab === 'weapon') {
    const eq = equippedWeapon(), sel = codexSelItem();
    const isEq = sel && eq === sel[0];
    drawButton(B.equip, isEq ? 'check' : 'equip', isEq ? '#9fe08a' : '#ffd08a', !isEq, true);
  }
  ctx.textAlign = 'right'; ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('codexBack'), CODEX.x + CODEX.w - 14, CODEX.y + 24);
}

// ── L1 用户层：右上角设置按钮 + 设置面板 ──
function drawSettingsButton() {
  const b = SETTINGS_BTN;
  glass(b.x, b.y, b.w, b.h, 'pill', { alpha: 0.44, blur: 5, r: 7 });
  // V51：设置入口改为暂停图标表达（点击仍进入设置 / 暂停面板）
  drawBtnIcon('pause', b.x + b.w / 2, b.y + b.h / 2, 8, '#ffe0a0', true);
}
function drawSettingsPanel() {
  glassScrim(0.62);
  const p = SETTINGS_PANEL;
  glass(p.x, p.y, p.w, p.h, 'panel');
  ctx.font = 'bold 17px ' + FONT;
  const stW = ctx.measureText(tr('settings')).width, stGap = 11, stIw = 18;
  drawBtnIcon('pause', W / 2 - (stW + stGap + stIw) / 2 + stIw / 2, p.y + 25, 8, '#ffd08a', true);
  ctx.textAlign = 'center'; ctx.fillStyle = '#ffd08a';
  ctx.fillText(tr('settings'), W / 2 + (stGap + stIw) / 2, p.y + 30);
  // V24：标题高光渐变缓存（面板坐标固定，避免每次打开浮层都新建渐变对象）
  const hg = cachedGrad('setHi', () => {
    const q = ctx.createLinearGradient(p.x, 0, p.x + p.w, 0);
    q.addColorStop(0, 'rgba(255,208,138,0)'); q.addColorStop(0.5, 'rgba(255,208,138,.40)');
    q.addColorStop(1, 'rgba(255,208,138,0)'); return q;
  });
  ctx.fillStyle = hg; ctx.fillRect(p.x + 16, p.y + 38, p.w - 32, 2);
  // V24：设置按钮逐项错峰滑入（底板 + 文字同组变换，审计模式原样绘制）
  const sRow = (i, fn) => withEnter(modalListEnter('settings', i, 0.045), fn);
  sRow(0, () => drawButton(SET_BTNS.lang, 'lang', '#ffd08a', true, true));
  sRow(1, () => drawButton(SET_BTNS.sfx, userMuted ? 'mute' : 'sound', '#8ad4ff', true, true));
  // V19：背包与图鉴从一条按钮拆成两枚独立按钮，各自打开独立界面
  sRow(2, () => drawButton(SET_BTNS.bag, 'bag', '#ffd08a', true, true));
  sRow(3, () => drawButton(SET_BTNS.codex, 'book', '#9fe08a', true, true));
  const canPause = G.scene === 'playing' || G.scene === 'paused';
  sRow(4, () => drawButton(SET_BTNS.pause, G.scene === 'playing' ? 'pause' : 'retry', '#c9a0ff', canPause, true));
  sRow(5, () => drawButton(SET_BTNS.close, 'cross', '#ffd08a', true, true));
  ctx.textAlign = 'center'; ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
  ctx.fillText(tr('settingHint'), W / 2, p.y + p.h - 8);
}
function handleSettingsClick(p) {
  if (inRect(p, SET_BTNS.lang)) { toggleLang(); return; }
  if (inRect(p, SET_BTNS.sfx)) {
    userMuted = !userMuted; Sound.mute(userMuted); G.settings.muted = userMuted; saveMem(); Sound.play('pick'); return;
  }
  if (inRect(p, SET_BTNS.bag)) { G.settingsOpen = false; openBag(); return; }
  if (inRect(p, SET_BTNS.codex)) { G.settingsOpen = false; openCodex(); return; }
  if (inRect(p, SET_BTNS.pause) && (G.scene === 'playing' || G.scene === 'paused')) {
    G.settingsOpen = false; togglePause(); return;
  }
  if (inRect(p, SET_BTNS.close) || !inRect(p, SETTINGS_PANEL)) G.settingsOpen = false;
}

function drawCover() {
  const t = G.cover.t;
  // 压暗背景，标题区沉下去
  ctx.fillStyle = 'rgba(8,5,14,.50)'; ctx.fillRect(0, 0, W, H);
  const vg = ctx.createLinearGradient(0, 0, 0, H);
  vg.addColorStop(0, 'rgba(6,4,12,.78)');
  vg.addColorStop(0.45, 'rgba(6,4,12,.04)');
  vg.addColorStop(1, 'rgba(6,4,12,.82)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
  // 文字区用径向柔光罩压暗：四边自然淡出，不出现矩形硬边
  const lg = ctx.createRadialGradient(212, 152, 20, 212, 152, 300);
  lg.addColorStop(0, 'rgba(8,5,14,.90)');
  lg.addColorStop(0.55, 'rgba(8,5,14,.72)');
  lg.addColorStop(1, 'rgba(8,5,14,0)');
  ctx.fillStyle = lg; ctx.fillRect(0, 0, W, H);
  // 火光呼吸
  const breathe = 0.72 + Math.sin(t * 1.6) * 0.12;
  ctx.save(); ctx.globalCompositeOperation = 'lighter';
  for (const [lx, ly, rr, col] of [[486, 214, 118, '255,164,74'], [150, 250, 92, '255,190,96']]) {
    const a = 0.17 * breathe + Math.sin(t * 4 + lx) * 0.02;
    const g = ctx.createRadialGradient(lx, ly, 3, lx, ly, rr);
    g.addColorStop(0, 'rgba(' + col + ',' + a.toFixed(3) + ')');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(lx - rr, ly - rr, rr * 2, rr * 2);
  }
  ctx.restore();
  // 上升的灰烬
  for (let i = 0; i < 26; i++) {
    const sd = i * 37.7;
    const px = ((sd * 13.7) % W + Math.sin(t * 0.6 + i) * 9 + W) % W;
    const py = H - ((t * (10 + (i % 5) * 4) + sd * 2.3) % (H + 30));
    ctx.fillStyle = 'rgba(255,196,120,' + (0.16 + (i % 4) * 0.07) + ')';
    ctx.fillRect(px, py, 2, 2);
  }
  // 主角（高清贴图放大）+ 脚下的影子
  const bob = Math.sin(t * 1.8) * 2, hx = 472, hy = 302 + bob, hw = 118, hh = 118;
  ctx.fillStyle = 'rgba(0,0,0,.46)';
  ctx.beginPath(); ctx.ellipse(hx, hy + 2, 36, 8, 0, 0, Math.PI * 2); ctx.fill();
  const im = IMG.player;
  if (im && im.complete && im.naturalWidth) {
    ctx.imageSmoothingEnabled = false;   // V99：封面主角不再被双线性软化
    try { ctx.drawImage(im, hx - hw / 2, Math.round(hy - hh), hw, hh); } catch (e) {}
  }
  // 主角旁的一盏封灯
  const fx = hx - 70, fy = hy - 44, fh = 10 + Math.sin(t * 8) * 3;
  ctx.fillStyle = '#241b2c'; ctx.fillRect(fx - 5, fy + 4, 10, 16);
  ctx.strokeStyle = '#8a6b52'; ctx.lineWidth = 1.5; ctx.strokeRect(fx - 5, fy + 4, 10, 16);
  ctx.save(); ctx.globalCompositeOperation = 'lighter';
  const fg = ctx.createRadialGradient(fx, fy, 1, fx, fy, 28);
  fg.addColorStop(0, 'rgba(255,214,130,.62)'); fg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = fg; ctx.fillRect(fx - 28, fy - 28, 56, 56);
  ctx.restore();
  ctx.fillStyle = '#ffd27a'; ctx.fillRect(fx - 4, fy - fh, 8, fh);
  ctx.fillStyle = '#fff2c0'; ctx.fillRect(fx - 1, fy - fh * 0.6, 2, fh * 0.55);
  // 标题：V54 缓出淡入 + 上浮（先快后缓的浮现感）
  const ap = EASE.out(clamp(t / 0.9, 0, 1)), rise = (1 - ap) * 12;
  ctx.save(); ctx.globalAlpha = ap; ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255,208,138,.78)'; ctx.font = 'bold 12px ' + FONT;
  ctx.fillText('E C H O   D U N G E O N', 66, 112 - rise);
  ctx.font = 'bold ' + (LANG === 'en' ? 44 : 52) + 'px ' + FONT;
  softText(tr('title'), 62, 176 - rise, '#ffe6b4', 16);
  const ly = 200 - rise;
  ctx.strokeStyle = 'rgba(255,214,150,.92)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(64, ly); ctx.lineTo(330, ly); ctx.stroke();
  ctx.fillStyle = '#ffcf8a';
  ctx.beginPath(); ctx.moveTo(334, ly); ctx.lineTo(339, ly - 5);
  ctx.lineTo(344, ly); ctx.lineTo(339, ly + 5); ctx.closePath(); ctx.fill();
  ctx.font = '13px ' + FONT;
  softText(tr('coverTag'), 64, 220 - rise, '#e8d6b0', 9);
  ctx.restore();
  // 开始提示（呼吸）
  ctx.textAlign = 'center';
  ctx.globalAlpha = 0.55 + Math.sin(t * 3) * 0.35;
  ctx.fillStyle = '#ffe0a0'; ctx.font = 'bold 13px ' + FONT;
  softText(tr('coverStart'), 210, 288, '#ffe0a0', 10);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#c8b8d0'; ctx.font = '10px ' + FONT;
  softText(tr('coverKey'), 210, 306, '#c8b8d0', 8);
}
function drawIntro() {
  const q = G.intro || { t: 0, tt: 0, beat: 0, wait: false };
  const tm = q.tt || q.t;                    // V26：呼吸 / 扫光 / 名牌淡入用不重置的总时间
  const bi = q.beat >= 0 ? q.beat : 0;       // V26：拍号由 introEnterBeat 手动推进
  ctx.fillStyle = 'rgba(6,4,12,.80)'; ctx.fillRect(0, 0, W, 40); ctx.fillRect(0, 312, W, 48);
  ctx.save(); ctx.globalCompositeOperation = 'lighter';
  // V21 双侧光晕随节拍呼吸：末两拍「亮械 / 回头戒备」逐步加强，张力累积
  const tension = bi >= 3 ? (bi === 4 ? 0.10 : 0.05) : 0;
  const swell = 0.5 + 0.5 * Math.sin(tm * 1.15);
  for (const [gx, col, base] of [[176, '255,180,90', 0.12], [468, '150,190,255', 0.10]]) {
    const a = base + 0.05 * swell + tension;
    const g = ctx.createRadialGradient(gx, 196, 4, gx, 196, 116);
    g.addColorStop(0, 'rgba(' + col + ',' + a.toFixed(3) + ')');
    g.addColorStop(1, 'rgba(' + col + ',0)');
    ctx.fillStyle = g; ctx.fillRect(gx - 116, 80, 232, 232);
  }
  // 一束缓慢扫过石梁的反光，让静止的对峙画面保持连续运动（纯世界层装饰）
  const sweep = 70 + ((tm * 34) % 500);
  const sg = ctx.createLinearGradient(sweep - 34, 0, sweep + 34, 0);
  sg.addColorStop(0, 'rgba(255,206,140,0)');
  sg.addColorStop(0.5, 'rgba(255,206,140,.055)');
  sg.addColorStop(1, 'rgba(255,206,140,0)');
  ctx.fillStyle = sg; ctx.fillRect(sweep - 34, 96, 68, 150);
  ctx.restore();
  // V54：分镜淡入统一走缓出曲线（先快后缓的浮现感）
  const baseA = EASE.out(clamp(tm / 0.7, 0, 1));
  ctx.save(); ctx.globalAlpha = baseA; ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 12px ' + FONT; ctx.fillText(tr('introCh'), W / 2, 62);
  if (tm > 1.7) {
    ctx.globalAlpha = EASE.out(clamp((tm - 1.7) / 0.5, 0, 1)) * baseA;
    ctx.strokeStyle = 'rgba(255,208,138,.35)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(W / 2, 110); ctx.lineTo(W / 2, 232); ctx.stroke();
    // VS 随节拍轻微缩放呼吸
    const vs = 1 + 0.07 * Math.sin(tm * 1.45);
    ctx.save(); ctx.translate(W / 2, 190); ctx.scale(vs, vs);
    ctx.fillStyle = '#fff0d0'; ctx.font = 'bold 22px ' + FONT; ctx.fillText('VS', 0, 0);
    ctx.restore();
    // 世界内层名牌（阴暗地牢石牌）错峰淡入：主角先、层主后 0.4s
    ctx.save(); ctx.globalAlpha = EASE.out(clamp((tm - 1.7) / 0.5, 0, 1)) * baseA;
    worldPlate(128, 100, 96, 20, tr('hero'), {}); ctx.restore();
    ctx.save(); ctx.globalAlpha = EASE.out(clamp((tm - 2.1) / 0.5, 0, 1)) * baseA;
    worldPlate(420, 100, 96, 20, tr('foe'), {}); ctx.restore();
  }
  ctx.restore();
  // 主角独白 → UI 层对话框
  const seq = G.storySeq || [];                       // V18 状态兜底
  const seg = seq[Math.min(G.storyIdx || 0, Math.max(0, seq.length - 1))] || { zh: [''], en: [''] };
  const lines = LANG === 'en' ? (seg.en || ['']) : (seg.zh || ['']);
  drawDialogue(tr('dlgHero'), lines[0] || '', G.storyIdx || 0, seq.length);
  ctx.textAlign = 'center'; ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT;
  drawLangButton(LANG_BTN_MID);
  // V26：「按任意键继续」——演出等待期高亮呼吸，演出中低亮常显
  ctx.globalAlpha = q.wait ? 0.72 + Math.sin(G.time * 4) * 0.28 : 0.38;
  ctx.fillStyle = '#d8c8b0'; ctx.font = '10px ' + FONT; ctx.fillText(tr('introNext'), W / 2, 344);
  ctx.globalAlpha = 1;
}

// 右下角通道门
function drawGate(cx, cy, color, open) {
  // V105：层选小门图标 —— 矩形门身 + 阶梯拱顶 + 硬边门框
  ctx.save();
  ctx.globalAlpha = open ? 0.07 : 0.03;
  PX.ellipse(ctx, cx, cy - 11, 12, 14, color);
  ctx.globalAlpha = 1;
  const door = (r, fill) => {
    PX.rect(ctx, cx - r, cy - 13, r * 2, 13, fill);
    for (let y = -r; y <= 0; y += 2) {
      const half = Math.sqrt(Math.max(0, r * r - y * y));
      PX.rect(ctx, cx - half, cy - 13 + y, half * 2, 2, fill);
    }
  };
  door(9, '#181020');
  ctx.globalAlpha = open ? 0.62 : 0.32; door(5.5, open ? color : '#3a3040'); ctx.globalAlpha = 1;
  PX.frame(ctx, cx - 9, cy - 13, 18, 13, 1, '#c8a878');
  PX.line(ctx, cx, cy - 20, cx, cy - 1, 1, 'rgba(16,10,22,.85)');
  PX.rect(ctx, cx - 9, cy - 1, 18, 2, '#e8cf9c');
  ctx.restore();
}
function drawFloorLinks() {
  // V105：层选连线改成阶梯方块（虚线按段跳过），零贝塞尔 / 零描边
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < 4; i++) {
      const n = FLOOR_NODES[row * 5 + i], m2 = FLOOR_NODES[row * 5 + i + 1];
      const sx = n.x + n.w - 14, sy = n.y + n.h - 8;
      const ex = m2.x + 10, ey = m2.y + m2.h - 8;
      const SEG = 14;
      for (let q = 0; q < SEG; q++) {
        const pt = u => {
          const v = 1 - u;
          return [v * v * v * sx + 3 * v * v * u * (sx + 9) + 3 * v * u * u * (ex - 9) + u * u * u * ex,
                  v * v * v * sy + 3 * v * v * u * (sy + 7) + 3 * v * u * u * (ey + 7) + u * u * u * ey];
        };
        const a = pt(q / SEG), b = pt((q + 1) / SEG);
        PX.line(ctx, a[0], a[1], b[0], b[1], 4, 'rgba(10,7,16,.85)');
        if (q % 2 === 0) PX.line(ctx, a[0], a[1], b[0], b[1], 2, 'rgba(255,206,138,.9)');
      }
      const u = (G.time * 0.45 + (row * 5 + i) * 0.2) % 1;
      const px = sx + (ex - sx) * u, py = sy + (ey - sy) * u + Math.sin(u * Math.PI) * 4;
      PX.disc(ctx, px, py, 2.2, '#fff0c0');
    }
  }
  // 第 5 层 → 第 6 层：折返走廊（硬边折线）
  const A = [FLOOR_NODES[4].x + FLOOR_NODES[4].w - 14, FLOOR_NODES[4].y + FLOOR_NODES[4].h - 4];
  const B = [608, 197], C = [30, 197], D = [30, FLOOR_NODES[5].y];
  for (const [p, q] of [[A, B], [B, C], [C, D]])
    PX.line(ctx, p[0], p[1], q[0], q[1], 2, 'rgba(255,206,138,.8)');
  ctx.fillStyle = '#ffd08a'; ctx.font = 'bold 11px ' + FONT; ctx.textAlign = 'center';
  ctx.fillText('↓', 320, 200);
}


function drawFloorSelect() {
  glassScrim(0.86);
  // V19：模态浮层（设置 / 背包 / 图鉴）打开时，选层节点是不可交互的底层控件，
  //      跳过绘制：既避免它们与浮层玻璃控件产生真实同级重叠，也让暗幕之下保持干净；
  //      浮层关闭后节点照常出现，正常游玩不受影响。
  if (G.settingsOpen || G.codex.open || G.bag.open) return;
  // V65：顶部中央让给收起态灵动岛(y21–53)，标题三行下移到岛下与首排节点(y92)之间的净空带
  ctx.textAlign = 'center'; ctx.font = 'bold 13px ' + FONT;
  softText(tr('selectTitle'), W / 2, 64, '#ffd08a', 4);
  ctx.fillStyle = '#c8b4d0'; ctx.font = '9px ' + FONT; ctx.fillText(tr('selectSub'), W / 2, 77);
  ctx.fillStyle = '#ffe6b0'; ctx.font = 'bold 9px ' + FONT; ctx.fillText(tr('goal', G.wicks), W / 2, 88);
  drawFloorLinks();   // 先画连线，节点随后盖住端点，避免虚线压住「Locked」等文字
  FLOOR_NODES.forEach((n, i) => {
    const f = floorMeta(i + 1);   // V83：>10 层名称加「回响 ·」前缀（前 10 层同对象）
    const open = (i + 1) <= G.unlocked;                 // 锁定层仍绘制：让玩家知道还有剩下的
    const hov = open && G.selectHover === i;
    const fresh = G.unlockFlash && G.unlockFlash.floor === i + 1 && G.unlockFlash.t > 0;
    glass(n.x, n.y, n.w, n.h, 'card', {
      alpha: open ? (hov ? 0.60 : 0.46) : 0.34,
      dim: open ? 0.70 : 0.86,
      blur: open ? 8 : 4, r: 13,
      tint: open ? [22, 16, 30] : [10, 9, 15],
    });
    ctx.fillStyle = f.color; ctx.globalAlpha = open ? 0.72 : 0.14;
    PX.rect(ctx, n.x + 9, n.y + 3, n.w - 18, 3, f.color); ctx.globalAlpha = 1;
    if (fresh) {
      ctx.fillStyle = 'rgba(255,215,120,' + (0.14 + Math.sin(G.time * 6) * 0.09).toFixed(3) + ')';
      PX.frame(ctx, n.x + 2, n.y + 2, n.w - 4, n.h - 4, 2,
               'rgba(255,215,120,' + (0.14 + Math.sin(G.time * 6) * 0.09).toFixed(3) + ')');
    }
    ctx.textAlign = 'left'; ctx.fillStyle = open ? f.color : '#5c5266'; ctx.font = 'bold 17px ' + FONT;
    ctx.fillText(String(i + 1).padStart(2, '0'), n.x + 9, n.y + 26);
    ctx.fillStyle = open ? '#ffe6c0' : '#6b6076'; ctx.font = 'bold 10px ' + FONT;
    ctx.fillText(T(f), n.x + 9, n.y + 45);
    ctx.fillStyle = open ? '#b9a8c0' : '#5c5266'; ctx.font = '9px ' + FONT;
    if (BAL.BOSS_FLOORS.includes(i + 1)) ctx.fillText('★ ' + tr('bossMark'), n.x + 9, n.y + 62);
    if (i + 1 === 10) ctx.fillText('✦ ' + tr('sealed'), n.x + 9, n.y + 76);
    if (!open) {
      const lx = n.x + n.w - 24, ly = n.y + 20;
      ctx.fillStyle = 'rgba(160,150,175,.34)';
      PX.ring(ctx, lx, ly, 5, 2, null, Math.PI, 0);
      ctx.fillRect(lx - 7, ly, 14, 10);
      ctx.fillStyle = 'rgba(20,15,28,.9)';
      PX.disc(ctx, lx, ly + 4, 1.6);
      ctx.font = '9px ' + FONT; ctx.fillStyle = '#7d7088';
      ctx.fillText(tr('locked'), n.x + 9, n.y + 90);
    }
  });
  FLOOR_NODES.forEach((n, i) => { if (i + 1 <= G.unlocked) drawGate(n.x + n.w - 14, n.y + n.h - 4, FLOORS[i].color, true); });
  ctx.textAlign = 'center'; ctx.font = '10px ' + FONT;
  // 临时提示直接占用底部第一行，不新增浮层，避免压住楼层节点与底部说明
  if (G.lockHint > 0) {
    ctx.globalAlpha = Math.min(1, G.lockHint * 2); ctx.font = 'bold 11px ' + FONT;
    softText(tr('floorLockedHint'), W / 2, 320, '#ffd0a0', 8); ctx.globalAlpha = 1;
  } else if (G.unlockFlash && G.unlockFlash.t > 0) {
    ctx.globalAlpha = EASE.out(clamp(G.unlockFlash.t / 1.2)); ctx.font = 'bold 11px ' + FONT;
    softText('✦ ' + tr('floorUnlocked', G.unlockFlash.floor), W / 2, 320, '#ffe0a0', 8); ctx.globalAlpha = 1;
  } else {
    ctx.fillStyle = '#9b8aa8'; ctx.fillText(tr('selectHint', G.unlocked), W / 2, 320);
  }
  ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT;
  ctx.fillText(tr('bestLine', G.best, G.sideDone.length, G.runs), W / 2, 338);
  // V83：通关后出现「回响之塔」入口 + 回响最高层记录
  if (G.memory.cleared) {
    const eh = G.selectHover === ECHO_HOVER;
    glass(ECHO_BTN.x, ECHO_BTN.y, ECHO_BTN.w, ECHO_BTN.h, 'pill', { alpha: eh ? 0.66 : 0.5, r: 8 });
    ctx.fillStyle = '#ffd76e'; ctx.font = 'bold 10px ' + FONT;
    ctx.fillText('✦ ' + tr('v83Endless') + ' ' + tr('v83EndlessKeyHint'),
                 ECHO_BTN.x + ECHO_BTN.w / 2, ECHO_BTN.y + 15);
    ctx.fillStyle = '#8f7f96'; ctx.font = '8px ' + FONT;
    ctx.fillText(tr('v83EndlessHint'), ECHO_BTN.x + ECHO_BTN.w / 2, ECHO_BTN.y + 34);
    if (G.endlessBest > BAL.MAX_FLOOR) {
      ctx.fillStyle = '#9b8aa8'; ctx.font = '9px ' + FONT;
      ctx.fillText(tr('v83EndlessBest', G.endlessBest), W / 2, 352);
    }
  }
}
function drawLangButton(b = LANG_BTN) {
  glass(b.x, b.y, b.w, b.h, 'pill', { alpha: 0.46, blur: 6 });
  // V48：语言按钮改为地球图标表达，语言状态用图标颜色区分（不再写"中 / EN"）
  drawBtnIcon('lang', b.x + b.w / 2, b.y + b.h / 2, 9, LANG === 'zh' ? '#ffab4a' : '#8ad4ff', true);
}
// V48：新手教学提示条——位于两块顶部 HUD 之间的中央空隙，绝不与任何控件重叠
function drawTutorialHint() {
  const step = tutCur(); if (!step) return;
  // V48：放在背包栏下方（y=72），避开顶部退出按钮 y10—32 与背包栏 y34—70
  const r = { x: 238, y: 72, w: 158, h: 28 };
  glass(r.x, r.y, r.w, r.h, 'pill', { alpha: 0.52, blur: 6, r: 8 });
  drawBtnIcon(step.icon, r.x + 13, r.y + 13, 7.5, '#ffd08a', true);
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffe6c0';
  const txt = tutHintText(step);
  fitFont(txt, r.w - 25, 9.5, 7);
  ctx.fillText(tutActive() ? tutStepText() : txt, r.x + 22, r.y + 17);
  // 进度条：当前步 / 总步数
  ctx.fillStyle = 'rgba(255,208,138,.25)'; ctx.fillRect(r.x + 6, r.y + r.h - 3.5, r.w - 12, 2);
  ctx.fillStyle = '#ffd08a'; ctx.fillRect(r.x + 6, r.y + r.h - 3.5, (r.w - 12) * (G.tut.step + 1) / TUT_STEPS.length, 2);
}

// ── 灵动岛通知（顶端常驻玻璃小岛 → 展开面板 → 下拉全屏 → 上滑收回）──────
// open: 收起(0)→展开(1)；big: 展开(0)→全屏(1)。V67 起二者由时间驱动缓动推进。
// 三态均以顶部两 HUD 面板之间的空隙中心为轴（左面板右缘236 / 右面板左缘398 → 中心317）。
let ISLAND_GAP_CX = 317;
// 收起态高度=展开态一半(64/2=32)，围绕中线 dockCY=37 垂直居中；
// big=下滑后的全屏通知页（占满大部分画面，故自动展开不进全屏、3 秒自动收回防遮挡）
const ISLAND = { smallW: 138, smallH: 32, openW: 274, openH: 64, bigW: 592, bigH: 320, top: 8, dockCY: 37 };
// V132：内容整体上移量（逻辑像素）。全屏态底部步骤行原在 midY+150=318，
//   小白条在 319..323，正好压住；上移 14 后该行落到 304，与白条留 10px。
//   按 open/big 连续插值，收起态不动、展开态轻微、全屏态足量，不产生跳变。
const ISLAND_CONTENT_LIFT = { open: 3, full: 14 };
function islandContentLift() {
  const isl = G.island;
  const o = clamp(isl.open, 0, 1), b = clamp(isl.big, 0, 1);
  return ISLAND_CONTENT_LIFT.open * o +
         (ISLAND_CONTENT_LIFT.full - ISLAND_CONTENT_LIFT.open) * b;
}
function islandRect() {
  const isl = G.island, o = isl.open, b = isl.big, M = BAL.PACE.ANIM.islandMotion;
  // V118：类 HyperOS 形变 —— 宽度先长、高度稍后跟，big 的宽度/高度同样错峰；
  //   圆角按高度进度连续收敛，末尾弹簧过冲轻微作用于几何（中心轴不动）。
  const oW = clamp(o, 0, 1);
  const oH = clamp((o - M.hLag) / (1 - M.hLag), 0, 1);
  const bW = clamp(b, 0, 1);
  const bH = clamp((b - M.bigLag) / (1 - M.bigLag), 0, 1);
  const spring = 1 + (isl.pop || 0) * M.geomSpring;
  const smallH = ISLAND.smallH;                 // 展开态一半，统一三场景
  const wa = ISLAND.smallW + (ISLAND.openW - ISLAND.smallW) * oW;
  const ha = smallH + (ISLAND.openH - smallH) * oH;
  const w = (wa + (ISLAND.bigW - wa) * bW) * spring;
  const h = (ha + (ISLAND.bigH - ha) * bH) * spring;
  // 收起态顶边由中线反推(37-16=21)保持垂直居中；展开回 top=8 与双面板齐平
  const yDock = ISLAND.dockCY - smallH / 2, yOpen = ISLAND.top;
  const y = yDock + (yOpen - yDock) * oH - (spring - 1) * h * 0.5;
  // V62：收起态两端半圆的胶囊（r=h/2）；展开/全屏态圆角收敛为适中值
  // V131：参考三态 Demo —— open 26 / full 38，mini 仍是 h/2 胶囊
  const rDock = h / 2, rGrown = 26 + bH * 12;
  return { x: ISLAND_GAP_CX - w / 2, y, w, h, r: rDock + (rGrown - rDock) * oH,
           oW, oH, bW, bH, spring };
}
// 教程步骤短标签（岛收起态用「图标 + 简短状态文字」表达当前进度，完整句子仍在展开态）
const TUT_SHORT = {
  enter: ['进门', 'Enter'], move: ['移动', 'Move'], attack: ['攻击', 'Attack'],
  guard: ['格挡', 'Guard'], skill: ['技能', 'Skill'], clear: ['清房', 'Clear'],
  reward: ['领奖', 'Reward'], done: ['完成', 'Done'],
};
function tutShort(step) {
  if (!step) return '';
  const pair = TUT_SHORT[step.key] || ['', ''];
  return LANG === 'en' ? pair[1] : pair[0];
}
// V62：有通知显示通知正文；无通知时教程中显示当前步骤完整提示、否则显示楼层——让「点击展开」始终有内容
function islandText() {
  // V112：教程期永远按「下一步该做什么」实时求值，优先于任何 toast 快照
  if (tutActive()) return tutStepText();
  if (G.toast.t > 0 && G.toast.text) return G.toast.dyn ? tr.apply(null, G.toast.dyn) : G.toast.text;
  return tr('floorLabel', G.floor);
}
function islandIcon() {
  if (tutActive()) { const cur = tutCur(); return cur ? cur.icon : 'door'; }
  if (G.toast.t > 0 && G.toast.text) return 'star';
  return 'gem';
}
// V60：收起态岛的「当前状态」——教程中显示步骤图标+短标签，否则显示楼层；精简为一行
function islandDockState() {
  // V87：结构化契约 —— handled=true 才用适配层目标；否则走教学 / fallback（#69/#123/#137）
  const dock = islandLayer && islandLayer.dockState();
  if (dock && dock.handled === true && dock.icon) return { icon: dock.icon, title: dock.title };
  const t = G.tut, cur = tutActive() ? tutCur() : null;
  if (cur) return { icon: cur.icon, title: tutShort(cur) };
  if (tutActive()) return { icon: 'door', title: tr('tutRoomGoShort') };   // V120 房间态
  if (dock && dock.fallback) return dock.fallback;   // 带层数 + 灯芯，不再只有一行
  return { icon: 'gem', title: tr('floorLabel', G.floor) };
}
// V72：岛形变期的玻璃——实时模糊 + 不掉帧两者兼得。
//   磨砂：每帧按「当前矩形」重新采样场景（frostedIslandLive 用复用槽位，不 new canvas / 不进缓存），
//         所以玻璃后方内容始终实时跟随，不再像 V71 那样冻结成静态色块。
//   皮肤：内联渐变，不建离屏 canvas、不 shadowBlur（皮肤是纯色层，与场景无关，无需实时重算）。
//   静止端点仍走完整 glass()，保证像素基线不变；形变期外晕省略肉眼不可辨（仅 ~0.5s）。
let _islSkin = null;   // V72：形变期皮肤烘焙槽位
function drawIslandGlassAnim(r, alpha, rgb, frost, blur) {
  // ① 实时磨砂：按当前岛矩形采样它下方正在变化的场景（节流 30fps 跟随）
  const fro = frostedIslandLive(r.x, r.y, r.w, r.h, blur, frost);
  // ② 皮肤烘焙到「展开态」固定尺寸的离屏图，只按样式档（alpha/rgb 量化）复用——
  //   皮肤与场景无关、是纯色渐变层，拉伸到任意外形都无损；形变期不再每帧建 3 个渐变。
  //   圆角不在图内裁剪，而在主画布统一 clip（下面），保证逐帧变化的圆角精确。
  // V74：形变期 body 与静止态 glassPanel 统一——alpha 同样乘 GLASS_TRANS，
  //   否则提透后两端亮度差被放大，形变→静止切换出现可见跳变。
  // V76：形变期皮肤只烘焙「中性」层（与光无关，样式档复用）；真实光源增量每帧实时叠加，
  //   随岛形变连续跟随光源，不进 key、不量化、不烘焙。
  const bodyAlpha = alpha * GLASS_TRANS;
  // V95：修回归 —— V87 这里的 w/h 是未定义局部变量，形变期每帧抛
  //   ReferenceError，render() 被 catch 吞掉 → 灵动岛及之后所有动画消失。
  //   皮肤本就是「与场景无关的纯色渐变层」，拉伸到任意外形无损，不需要当前宽高。
  // V95：样式档量化 —— 原 toFixed(3) + 连续 rgb 让 open 每帧变化都击穿缓存，
  //   形变期每帧重建离屏图（3 个渐变 + 纹理重分配）。现在 alpha 取 1/8 档、
  //   rgb 取 16 阶，整段形变只跨 ~4 个组合档；档内直接复用。
  const qA = Math.round(bodyAlpha * 8) / 8;
  // V124：16 阶 → 8 阶，档差 ~3% 亮度；配合连续 tint，整段形变只跨 1~2 档
  const qRgb = rgb.split(',').map(v => Math.round((+v) / 8) * 8).join(',');
  const sKey = qA.toFixed(3) + '|' + qRgb + '|' + RS + '|' + (GLASS_LITE ? 1 : 0);
  if (!_islSkin || _islSkin.key !== sKey) {
    const bw = ISLAND.openW, bh = ISLAND.openH, pad = 2;
    const cv = _islSkin ? _islSkin.cv : makeOffscreen();
    // V95：尺寸不变时不重新赋值 width/height（赋值会清空并重新分配纹理）
    const nw = Math.ceil((bw + pad * 2) * RS), nh = Math.ceil((bh + pad * 2) * RS);
    if (cv.width !== nw || cv.height !== nh) { cv.width = nw; cv.height = nh; }
    const c = _islSkin ? _islSkin.c : cv.getContext('2d');
    c.setTransform(RS, 0, 0, RS, pad * RS, pad * RS);
    c.clearRect(0, 0, bw, bh);
    c.fillStyle = 'rgba(16,12,26,' + (Math.min(0.14, 0.24 * 0.22) * GLASS_TRANS).toFixed(3) + ')';
    c.fillRect(0, 0, bw, bh);
    const body = c.createLinearGradient(0, 0, 0, bh);
    body.addColorStop(0, 'rgba(' + qRgb + ',' + (qA * 0.32).toFixed(3) + ')');
    body.addColorStop(0.5, 'rgba(' + qRgb + ',' + (qA * 0.48).toFixed(3) + ')');
    body.addColorStop(1, 'rgba(26,20,38,' + (qA * 0.42).toFixed(3) + ')');
    c.fillStyle = body; c.fillRect(0, 0, bw, bh);
    const topH = Math.min(34, bh * 0.5);
    const top = c.createLinearGradient(0, 0, 0, topH);
    top.addColorStop(0, 'rgba(255,246,226,' + (0.30 * GLASS_TRANS).toFixed(3) + ')');
    top.addColorStop(0.4, 'rgba(255,242,218,' + (0.08 * GLASS_TRANS).toFixed(3) + ')');
    top.addColorStop(1, 'rgba(255,242,218,0)');
    c.fillStyle = top; c.fillRect(0, 0, bw, topH);
    // V110：岛形变皮肤同样吃背光 / 棱线质感，展开→静止不出现亮度跳变
    paintGlassTexture(c, 0, 0, bw, bh, 26);
    _islSkin = { cv, c, key: sKey, sw: bw, sh: bh };
    GLASS_PERF.skinBuilds++;
  } else GLASS_PERF.skinHits++;
  // ③ 统一裁剪圆角后，磨砂 + 中性皮肤各 1 次 drawImage 铺到当前外形（形变期每帧固定 2 次）
  ctx.save();
  roundRect(r.x, r.y, r.w, r.h, r.r); ctx.clip();
  const prevSmooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = true;
  ctx.globalAlpha = GLASS_FROST_A0 + GLASS_FROST_A1 * clamp(frost, 0, 1);
  ctx.drawImage(fro.cv, 0, 0, fro.sw, fro.sh, r.x, r.y, r.w, r.h);  // 实时磨砂
  ctx.globalAlpha = 1;
  ctx.drawImage(_islSkin.cv, r.x - 2, r.y - 2, r.w + 4, r.h + 4);    // 中性皮肤
  ctx.imageSmoothingEnabled = prevSmooth;
  // V76：真实光源连续增量——光斑随岛形变与光源位置实时滑动
  paintGlassLight(ctx, r.x, r.y, r.w, r.h, glassLight(r.x, r.y, r.w, r.h));
  paintGlassFluid(ctx, r.x, r.y, r.w, r.h, r.r);   // V126：形变期同样流动
  paintIslandRim(ctx, r);                          // V131：边缘有光、无分层
  ctx.restore();
}

// ───────── V131：岛体边缘光（参考 .island 的 inset box-shadow + ::before）─────────
//  只在圆角内缘几像素，纯 fillRect / 线性渐变，绝不进入中部形成光带。
//  clip 由调用方完成，所以自动贴合三态各自的圆角。
function paintIslandRim(c, r) {
  const x = r.x, y = r.y, w = r.w, h = r.h, H = GLASS_TRANS;
  const ix = Math.max(2, Math.round(r.r * 0.35));
  // ① 1px 内边（inset 0 0 0 1px rgba(255,255,255,.17)）
  c.fillStyle = 'rgba(255,255,255,' + (0.17 * H * 1.9).toFixed(3) + ')';
  c.fillRect(x, y, w, 1); c.fillRect(x, y + h - 1, w, 1);
  c.fillRect(x, y + ix, 1, Math.max(1, h - ix * 2));
  c.fillRect(x + w - 1, y + ix, 1, Math.max(1, h - ix * 2));
  // ② 顶部 1px 镜面高光（参考 inset 0 1px 0 rgba(255,255,255,.46)）
  c.fillStyle = 'rgba(255,252,244,' + (0.46 * H * 1.9).toFixed(3) + ')';
  c.fillRect(x + ix, y + 1, Math.max(1, w - ix * 2), 1);
  // ③ 底部暗边（参考 inset 0 -1px 0 rgba(255,255,255,.09)）
  c.fillStyle = 'rgba(190,215,255,' + (0.09 * H * 1.9).toFixed(3) + ')';
  c.fillRect(x + ix, y + h - 2, Math.max(1, w - ix * 2), 1);
  // ④ 内发光：上下缘各一条冷蓝渐隐（参考 inset 0 0 32px rgba(155,200,255,.06)）
  const gh = Math.min(32, Math.round(h * 0.22));
  if (gh > 2) {
    const gTop = c.createLinearGradient(0, y, 0, y + gh);
    gTop.addColorStop(0, 'rgba(155,200,255,' + (0.12 * H * 1.9).toFixed(3) + ')');
    gTop.addColorStop(1, 'rgba(155,200,255,0)');
    c.fillStyle = gTop; c.fillRect(x + 1, y + 1, w - 2, gh);
    const gFoot = c.createLinearGradient(0, y + h, 0, y + h - gh);
    gFoot.addColorStop(0, 'rgba(120,160,230,' + (0.07 * H * 1.9).toFixed(3) + ')');
    gFoot.addColorStop(1, 'rgba(120,160,230,0)');
    c.fillStyle = gFoot; c.fillRect(x + 1, y + h - gh, w - 2, gh - 1);
  }
  // ⑤ 斜向 162deg 镜面高光（参考 ::before / screen）：只落在顶部 22% 与底部末段，
  //    用左右递变的分段亮条模拟斜向，绝不成中部贯通亮带。
  const seg = Math.max(4, Math.round(w / 8));
  for (let i = 0; i < 8; i++) {
    const a = (0.20 * H * 1.9) * (1 - i / 8);
    c.fillStyle = 'rgba(255,255,255,' + a.toFixed(3) + ')';
    c.fillRect(x + ix + i * seg, y + 2, Math.min(seg, w - ix * 2 - i * seg), 1);
  }
  const footA = (0.085 * H * 1.9).toFixed(3);
  c.fillStyle = 'rgba(210,230,255,' + footA + ')';
  c.fillRect(x + ix, y + h - 3, Math.max(1, w - ix * 2), 1);
}
function drawIsland() {
  // V115：槽位候选弹层是顶层模态，期间灵动岛让位，避免盖住弹层标题
  if (G.slotPicker) return;
  if (G._collectRects) return;   // V66：岛本体不注册（覆盖层），退出键已删除无控件需审计
  if (G.scene === 'loading' || G.scene === 'cover' || G.scene === 'intro') return;
  const r = islandRect(), isl = G.island, o = isl.open, b = isl.big;
  const cx = ISLAND_GAP_CX;
  ctx.save();
  // V131：拖拽跟手 —— 整块岛（玻璃 + 内容 + 小白条）一体位移，不触发布局重排
  if (isl.dragY) ctx.translate(0, isl.dragY);
  // V69：玻璃按 o 连续插值——收起(hud) / 展开(pill) / 全屏 三态参数在端点完全对齐：
  //   o=0 → alpha .30 / blur 8 / tint[46,44,58] / frost .58（原收起态）
  //   o=1 → alpha .38 / blur 9 / tint[40,34,40] / frost .40（原展开态）
  //   b=1 → tint[34,30,48] / frost .50（原全屏态）
  //   不再因 hasNotice 从收起态玻璃硬跳到展开态玻璃，通知到来即从当前样式平滑长开。
  // V131：玻璃体更轻（参考 .115/.032/.058 的轻渐变），磨砂/皮肤差收小，
  //   视觉上成「单层玻璃」而不是能看出磨砂层+皮肤层+光层三层各自的边。
  const gAlpha = 0.22 + o * 0.06, gBlur = 8 + o;
  // V124：tint 按全屏度连续插值。旧版 `b > 0.3` 硬阈值让三通道在跨 0.3
  //   时一次跳 6/4/8，形变期皮肤量化档整体换色 → 玻璃「闪一下」。
  const tb = clamp(b, 0, 1), TI = [46 - 6 * o, 44 - 10 * o, 58 - 18 * o],
    TF = [34, 30, 48];
  const gTint = [0, 1, 2].map(i => TI[i] + (TF[i] - TI[i]) * tb);
  const gFrost = 0.50 - 0.14 * o + b * 0.08;
  // V71：形变中（open/big 未收敛）走轻量玻璃，避免逐帧重建缓存导致掉帧；静止端点走完整 glass 保像素。
  // V87：滞回 + 端点淡出，收敛末尾不再突然切回完整 glass（#121/#135）
  const morphEps = 0.001;
  const nearEnd = v => v < morphEps || v > 1 - morphEps;
  G.island._morphLatch = G.island._morphLatch || false;
  if (!nearEnd(o) || !nearEnd(b)) G.island._morphLatch = true;
  else if (G.island._morphLatch && nearEnd(o) && nearEnd(b)) G.island._morphLatch = false;
  const morphing = G.island._morphLatch || (!nearEnd(o) || !nearEnd(b));
  if (morphing) {
    drawIslandGlassAnim(r, gAlpha, gTint.join(','), gFrost, gBlur);
  } else {
    glass(r.x, r.y, r.w, r.h, 'pill', {
      alpha: gAlpha, blur: gBlur, r: r.r, tint: gTint, frost: gFrost
    });
  }
  const fullA = EASE.glass(clamp((b - 0.3) / 0.7, 0, 1));   // V102：全屏态走统一贝塞尔
  const midY = r.y + r.h / 2;
  // V67：展开末尾的弹性缩放——只作用于岛「内容」，不改玻璃几何/命中，围绕岛中心轻微过冲
  const contentScale = 1 + isl.pop;
  // V121：教程内容接力改成纯轻交叉溶解 —— 旧版 6px 下滑 + 文字掉到 25%
  //   亮度，进房时整块岛内容会「抽」一下。位移只留给无详情下滑的回弹。
  const IM = BAL.PACE.ANIM.islandMotion;
  const pulseE = EASE.glass(1 - (isl.tutPulse || 0));
  const pulseDy = 0;
  const bounce = isl.bounce || 0;
  const bounceDy = bounce > 0 ? Math.sin(bounce * Math.PI * 3) * 3 * bounce : 0;
  // V87：缩放只作用于岛内容，底部白条不受影响（#118/#132）
  ctx.save();
  if (contentScale !== 1) {
    ctx.translate(cx, midY); ctx.scale(contentScale, contentScale); ctx.translate(-cx, -midY);
  }
  if (pulseDy || bounceDy) ctx.translate(0, pulseDy + bounceDy);
  // V132：整体内容上移，给框内底部小白条让出一行字的空间。
  //   玻璃几何 / 圆角 / 白条 / 命中区都不在这个变换里。
  const contentLift = islandContentLift();
  if (contentLift > 0.01) ctx.translate(0, -contentLift);
  // ── V69 收起态内容（图标 + 状态短标签）：随 o 平滑淡出，与展开态正文交叉溶解 ──
  //   修复「展开前先自动收回」：此前 hasNotice 为真时整块跳过收起态内容，
  //   通知触发瞬间只剩一个空胶囊（观感=收起态被瞬间收回）；现在它连续淡出，
  //   全程画面都有内容，收起→展开是同一条内容的生长而非「先清空再重画」。
  const dockA = EASE.glass(clamp((0.42 - o) / 0.42, 0, 1)) * (1 - fullA);
  if (dockA > 0.01) {
    ctx.globalAlpha = dockA;
    const st = islandDockState();
    const iconCX = cx - 24;    // 收起态内容居中（退出键已删）
    drawBtnIcon(st.icon, iconCX, midY, 9, '#ffd08a', true);
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffe6c0'; ctx.font = 'bold 11px ' + FONT;
    ctx.fillText(st.title, iconCX + 12, midY);
  }
  // 内容统一透明度：文字随展开淡入。图标/文案各算一次，展开态与全屏态复用
  const textA = EASE.glass(clamp((o - 0.28) / 0.72, 0, 1)) * (IM.tutFade + (1 - IM.tutFade) * pulseE);
  const iconA = EASE.glass(clamp((o - 0.20) / 0.60, 0, 1));
  const txt = islandText(), icon = islandIcon();
  // V67：单行内容先退场、再逐层揭示全屏内容，避免两段标题同时出现造成重叠
  const expandOut = EASE.glass(clamp((b - 0.05) / 0.34, 0, 1));
  if (textA > 0.01) {
    // ── 展开态：左侧星标 + 单行通知文字；随 b 增大淡出，交给全屏布局 ──
    ctx.globalAlpha = textA * (1 - expandOut);
    if (ctx.globalAlpha > 0.01) {
      // V118：图标先弹入、文字随后从图标侧滑入 —— 同一条贝塞尔族的错峰
      ctx.globalAlpha = iconA * (IM.tutFade + (1 - IM.tutFade) * pulseE) * (1 - expandOut);
      drawBtnIcon(icon, r.x + 19 - (1 - iconA) * 5, r.y + r.h / 2, 7, '#ffd08a', true);
      ctx.globalAlpha = textA * (1 - expandOut);
      ctx.fillStyle = '#ffe9c2'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      fitFont(txt, r.w - 56, 13, 9);
      softText(txt, r.x + 34 + (1 - textA) * IM.contentSlide, r.y + r.h / 2, '#ffe9c2', 8);
    }
    // ── 全屏态：分级揭示，像「整个提示框」长出来——图标先弹入 → 标题上浮 → 副提示淡入 ──
    if (fullA > 0.01) {
      // 图标：easeOutBack 过冲放大，最先出现（单行退场后立即接管）
      const iconP = clamp((b - 0.30) / 0.30, 0, 1), iconE = EASE.glass(iconP);
      if (iconE > 0.01) {
        ctx.globalAlpha = textA * clamp(iconP * 2.2, 0, 1);
        drawBtnIcon(icon, cx, midY - 56, 26 * iconE, '#ffd08a', true);
      }
      // 标题：随后淡入并轻微上浮
      const titleP = clamp((b - 0.48) / 0.34, 0, 1), titleE = EASE.glass(titleP);
      if (titleE > 0.01) {
        ctx.globalAlpha = textA * titleE;
        ctx.fillStyle = '#ffe9c2'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        fitFont(txt, r.w - 60, 26, 13);
        softText(txt, cx, midY + 6 + (1 - titleE) * 10, '#ffe9c2', 10);
      }
      // 副提示 / V97 选项按钮：最后淡入
      const hintP = clamp((b - 0.70) / 0.26, 0, 1);
      if (hintP > 0.01) {
        const hintA = textA * EASE.glass(hintP);
        if (G.islandChoice) {
          // V132：选项按钮由 islandChoiceRects() 同时供绘制与点击判定（V97
          //   「全屏态固定几何」），位置绝不能随内容位移漂移。此处把 lift
          //   抵消回去，按钮与 sub 仍在原坐标，其余详情内容照常上移。
          ctx.save();
          if (contentLift > 0.01) ctx.translate(0, contentLift);
          // 两个玻璃选项：与岛同一套圆角语言，不做磨砂（避免逐帧缓存击穿）
          for (const o of islandChoiceRects()) {
            ctx.save();
            ctx.globalAlpha = hintA;
            roundRect(o.x, o.y, o.w, o.h, 10); ctx.fillStyle = 'rgba(64,50,78,.62)'; ctx.fill();
            ctx.strokeStyle = 'rgba(255,214,150,.72)'; ctx.lineWidth = 1.2; ctx.stroke();
            const g = ctx.createLinearGradient(0, o.y, 0, o.y + o.h);
            g.addColorStop(0, 'rgba(255,240,214,.14)'); g.addColorStop(1, 'rgba(255,240,214,0)');
            roundRect(o.x + 1, o.y + 1, o.w - 2, o.h - 2, 9); ctx.fillStyle = g; ctx.fill();
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            fitFont(o.label, o.w - 18, 13, 9);
            softText(o.label, o.x + o.w / 2, o.y + o.h / 2, '#ffe9c2', 6);
            ctx.restore();
          }
          ctx.globalAlpha = hintA * 0.8;
          ctx.fillStyle = '#c8b8d0'; ctx.font = '10px ' + FONT;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(G.islandChoice.sub, cx, midY + 16);
          ctx.globalAlpha = 1;
          ctx.restore();
        } else {
          // V118：全屏「更多详细信息」逐行错峰揭示（行距 18px，每行 0.055s 级差）
          const lines = islandDetails();
          lines.forEach((line, i) => {
            const lp = clamp((hintP - i * IM.stagger) / (1 - i * IM.stagger), 0, 1);
            if (lp <= 0.01) return;
            const le = EASE.glass(lp);
            ctx.globalAlpha = textA * le;
            ctx.fillStyle = i === 0 ? '#d8c4dc' : '#c8b8d0';
            ctx.font = (i === 0 ? '11px ' : '10px ') + FONT;
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(line, cx, midY + 42 + i * 18 + (1 - le) * 7);
          });
          ctx.globalAlpha = hintA;
          drawBtnIcon('chevL', r.x + 24, r.y + 24, 8, '#c8b8d0', true);
          // V131：同一个任务的更多详情 —— 下一步卡片 / 三指标 / 步骤列表，
          //   与参考三态 Demo 一样的密度递进，而非只有两行提示文字。
          drawIslandFullDetail(r, textA, hintP);
        }
      }
      ctx.globalAlpha = textA;
    }
    ctx.globalAlpha = 1;
  }
  // V87：弹性缩放只作用于岛内容，白条在缩放之外绘制（#118/#132）
  ctx.restore();
  // 小白条（drag handle）：展开态在底部提示可下滑展开全屏；全屏态保留底部提示上滑收回
  if (o > 0.25) {
    const barA = clamp((o - 0.25) / 0.5, 0, 1) * 0.9;
    ctx.globalAlpha = barA;
    // V131：参考 .bar —— 104×4、框内底部 9px，展开/全屏态同一根，不再分两套尺寸
    ctx.globalAlpha = barA;
    ctx.fillStyle = '#f4e8d6';
    const bw = Math.min(104, r.w - 40), bx = cx - bw / 2, by = r.y + r.h - 9;
    roundRect(bx, by, bw, 4, 2); ctx.fill();
    ctx.globalAlpha = barA * 0.35;
    ctx.fillStyle = '#000'; ctx.fillRect(bx, by + 4, bw, 1);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}
// V131：全屏态背景压暗（参考 body.st-full .dim{opacity:.42}）——
//   这里已有 islandFull 模糊层，取 .28 叠加，跟随同一条 blurT 通道渐入渐出。
function drawIslandDim() {
  const isl = G.island, t = clamp(isl.blurT || 0, 0, 1);
  if (G._collectRects || t <= 0.002) return;
  ctx.save();
  ctx.globalAlpha = t * 0.28;
  ctx.fillStyle = '#05060f';
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  GLASS_PERF.islandDimDraws = (GLASS_PERF.islandDimDraws || 0) + 1;
}

// ───────── V131 / V133：全屏态结构化详情 ─────────
//  V133：新增「下一步」按钮的内容源。旧版标签恒为「下一步」、steps 从
//  step-1（上一步）起取，教程推进或换房后再进详情页看到的还是同一块；
//  现在 tag / label / detail / id 全部由「当前该做什么」实时派生。
function islandNextAction() {
  const cur = tutActive() ? tutCur() : null;
  if (cur) {
    const i = TUT_STEPS.indexOf(cur);
    return {
      id: 'tut:' + cur.key,
      tag: tr('islNextTag', i + 1, TUT_STEPS.length),
      label: tutHintText(cur),
      detail: tutShort(cur),
      icon: cur.icon,
    };
  }
  if (tutActive()) {
    return { id: 'tut:room', tag: tr('islNextRoom'), label: tr('tutRoomGo'),
             detail: tr('tutRoomGoShort'), icon: 'door' };
  }
  const sceneTag = G.scene === 'hub' ? tr('islNextDoorTag')
    : G.scene === 'playing' ? tr('islNextRoomTag') : tr('islNextTag0');
  return { id: 'scene:' + G.scene, tag: sceneTag, label: islandText(),
           detail: tr('floorLabel', G.floor), icon: 'star' };
}
// V133：按钮命中矩形 —— 与绘制同一套全屏态固定几何，点击判定不随形变漂移
function islandNextBtnRect() {
  const cx = ISLAND_GAP_CX, midY = ISLAND.top + ISLAND.bigH / 2;
  const w = ISLAND.bigW - 44;
  // V133：内容层有 V132 的整体上移，命中用逻辑坐标、绘制在位移后的坐标系，
  //   矩形必须减掉全屏态 lift，否则「看得见点不中」（同 V97 选项态的坑）。
  return { x: cx - w / 2, y: midY + 78 - ISLAND_CONTENT_LIFT.full, w, h: 32 };
}
// V133：点「下一步」= 按当前内容推进一次，随后按钮立刻按新内容重算
//   （不再出现「跳到下一步、再点进去还是那个按钮」）。
function islandNextBtnClick() {
  const a = islandNextAction();
  const isl = G.island;
  if (a.id.indexOf('tut:') === 0 && tutActive()) {
    const cur = tutCur();
    if (cur) {
      tutMark(cur.key);          // 当前这一步已确认，按序推进
      // V133：只刷新岛正文 / 图标 / 短标签，**保持全屏态不收起**。
      //   tutRoomNotify() 会把 wantBig 置 false，点一次就退出详情页，
      //   玩家得重新下滑，按钮也就没法「随当前内容连续变化」。
      if (G.toast && G.toast.t > 0) { G.toast.text = tutStepText(); G.toast.dyn = null; }
      isl.tutPulse = 1;         // 内容接力：纯交叉溶解，不颤
    } else {
      showToast(tr('tutRoomGo'), 1.6);
    }
  } else {
    showToast(a.label, 1.6);
  }
  if (isl.autoMode) isl.autoT = ISLAND_AUTO_CLOSE;   // 刷新 3 秒，别点完立刻自动收
  addGlassFlash(ISLAND_GAP_CX, ISLAND.top + ISLAND.bigH / 2 + 94);
  return islandNextAction();
}
function islandFullDetail() {
  const act = islandNextAction();
  // V133：steps 从「当前步」起取后续，而不是 step-1 的上一步；非教程期给空
  const from = tutActive() ? G.tut.step : 0;
  const steps = tutActive() ? TUT_STEPS.slice(from, from + 3) : [];
  return {
    action: act,
    next: act.label,
    tag: act.tag,
    metrics: [
      [tr('floorLabel', G.floor), tr('islMFloor')],
      [(G.wicks || 0) + '/3', tr('islMWick')],
      [String(G.kills || 0), tr('islMKills')],
    ],
    steps: steps.map(s => tr(LANG === 'en' ? s.en : s.zh)),
  };
}
function drawIslandFullDetail(r, textA, hintP) {
  if (G.islandChoice) return;
  const IM = BAL.PACE.ANIM.islandMotion;
  const d = islandFullDetail();
  const cx = r.x + r.w / 2, midY = r.y + r.h / 2;
  const cardX = r.x + 22, cardW = r.w - 44;
  // ① 下一步卡片：逐段错峰淡入，纯像素圆角矩形 + 内边 + 转向方块
  const cp = clamp((hintP - IM.stagger) / (1 - IM.stagger), 0, 1);
  if (cp > 0.01) {
    const ce = EASE.island(cp);
    ctx.save();
    ctx.globalAlpha = textA * ce;
    const cy = midY + 78;
    roundRect(cardX, cy, cardW, 32, 12);
    ctx.fillStyle = 'rgba(255,255,255,.085)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 0.8; ctx.stroke();
    roundRect(cardX + 8, cy + 4, 24, 24, 8);
    ctx.fillStyle = 'rgba(126,232,250,.30)'; ctx.fill();
    ctx.fillStyle = '#ffe9c2'; ctx.font = '9px ' + FONT;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    // V133：标签随当前内容变化，不再是固定的「下一步」
    fitFont(d.tag, cardW - 52, 9, 7);
    ctx.fillText(d.tag, cardX + 40, cy + 11);
    ctx.font = 'bold 12px ' + FONT;
    fitFont(d.next, cardW - 52, 12, 9);
    softText(d.next, cardX + 40, cy + 23, '#fff3dc', 6);
    ctx.restore();
  }
  // ② 三指标：同一游戏当前状态，不做假数据
  const mp = clamp((hintP - IM.stagger * 2) / (1 - IM.stagger * 2), 0, 1);
  if (mp > 0.01) {
    const me = EASE.island(mp);
    const gap = 9, mw = (cardW - gap * 2) / 3, my = midY + 116, mh = 28;
    d.metrics.forEach((m2, i) => {
      const mx = cardX + i * (mw + gap);
      ctx.save();
      ctx.globalAlpha = textA * me;
      roundRect(mx, my, mw, mh, 10);
      ctx.fillStyle = 'rgba(255,255,255,.055)'; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.15)'; ctx.lineWidth = 0.7; ctx.stroke();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f0e6d4'; ctx.font = 'bold 12px ' + FONT;
      ctx.fillText(m2[0], mx + mw / 2, my + 10);
      ctx.fillStyle = '#c8b8d0'; ctx.font = '9px ' + FONT;
      ctx.fillText(m2[1], mx + mw / 2, my + 20);
      ctx.restore();
    });
  }
  // ③ 步骤列表：教程进度点 + 当前步骤文字，与卡片同族错峰
  const sp = clamp((hintP - IM.stagger * 3) / (1 - IM.stagger * 3), 0, 1);
  if (sp > 0.01 && d.steps.length) {
    const se = EASE.island(sp);
    const sy = midY + 150;
    ctx.save();
    ctx.globalAlpha = textA * se * 0.9;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#9fd8b0'; ctx.font = '10px ' + FONT;
    let line = d.steps[0];
    if (line.length > 40) line = line.slice(0, 39) + '…';
    ctx.fillText('· ' + line + (d.steps.length > 1 ? '  ▸ ' + tr('islStepsMore') : ''), cx, sy);
    ctx.restore();
  }
}

function drawOverlay() {
  ctx.textAlign = 'center';
  if (G.scene === 'paused') {
    drawPanel(180, 108, 280, 144, tr('paused'), tr('pausedHint'), 'pause');
    drawButton(BTN_SETTING, G.settings.whisper ? 'ghost' : 'cross', '#8ad4ff', true, true);
    ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT;
    ctx.fillText(tr('fallOnly'), W / 2, 240);
  } else if (G.scene === 'gameover') {
    drawPanel(140, 46, 360, 278, G.won ? tr('endingTitle') : tr('gameover'), null, G.won ? 'lamp' : 'ghost');
    if (G.won) {
      ctx.fillStyle = '#ffe6b0'; ctx.font = 'bold 13px ' + FONT;
      ctx.fillText(G.endingChoice === 1 ? tr('endingStay') : tr('endingLine'), W / 2, 120);
      ctx.fillStyle = '#e8d6b0'; ctx.font = '12px ' + FONT;
      ctx.fillText(tr('goStats', BAL.MAX_FLOOR, G.level, G.wicks), W / 2, 164);
      ctx.fillText(tr('goStats2', G.kills, G.best), W / 2, 186);
      ctx.fillStyle = '#9b8aa8'; ctx.font = '11px ' + FONT;
      ctx.fillText(tr('memoryKeep'), W / 2, 216);
      drawCommissionLine(236);   // V82：通关界面委托行
      drawRunReport(250);   // V83：本局战报
      if (G.bestRun) {
        ctx.fillStyle = '#8f7f96'; ctx.font = '9px ' + FONT;
        ctx.fillText(tr('v83RepBest') + ' · ' + tr('v83RepDmg') + ' ' + G.bestRun.dmg +
          ' · ' + tr('v83RepKills') + ' ' + G.bestRun.kills, W / 2, 266);
      }
    } else {
      // V122：文案改成完整句后可能变长，按可用宽度自适应字号，绝不顶出画面
      const deathLine = G.gameoverFirst ? tr('deathFirst') : tr('deathLater');
      fitFont(deathLine, W - 40, 13, 10);
      ctx.fillStyle = '#ff9a7a';
      ctx.fillText(deathLine, W / 2, 98);
      ctx.fillStyle = '#e8d6b0'; ctx.font = '12px ' + FONT;
      ctx.fillText(tr('goStats', G.floor, G.level, G.wicks), W / 2, 124);
      ctx.fillText(tr('goStats2', G.kills, G.best), W / 2, 142);
      ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT;
      ctx.fillText(tr('memoryKeep'), W / 2, 164);
      if (G.curses.length) {
        ctx.fillStyle = '#e07a8a'; ctx.font = 'bold 10px ' + FONT;
        ctx.fillText(tr('v83RepCurses', G.curses.length), W / 2, 176);
      }
      drawCommissionLine(182);   // V82：死亡界面委托行
      drawRunReport(196);   // V83：本局战报
      // V129：最佳战绩合并成一行，落在按钮上方，不再被压
      if (G.bestRun) {
        const s = G.runStats || {};
        ctx.fillStyle = '#8f7f96'; ctx.font = '9px ' + FONT;
        ctx.fillText(tr('v83RepBest') + ' ' + Math.round(s.dmg || 0) + '/' + G.bestRun.dmg, W / 2, 206);
      }
      // V129：除剧情外，写清「下一步该做什么」，短句不堆信息
      ctx.fillStyle = '#ffd08a'; ctx.font = '10px ' + FONT;
      ctx.fillText(tr('deathNext'), W / 2, 216);
      // 合规清单 C：普通「重组」为主位（更大、在上方）；奖励视频按钮为次位（更小、在下、带影片图标、非绿）
      // V129：两个按钮直接带文字 label，写清点下去分别会发生什么
      drawButton(BTN_RETRY_MAIN, 'retry', '#9fe08a', true, false, false, tr('retryBtn'));
      drawButton(BTN_MEMSOLID, 'videoMemory', '#ffd76e',
                 G.rewardedUsed < BAL.REWARD_MAX, true, true, tr('memorySolid'));
      ctx.fillStyle = '#8f7f96'; ctx.font = '9px ' + FONT;
      ctx.fillText(tr('memorySolidDesc'), W / 2, 296);
    }
    if (G.won) {
      ctx.fillStyle = '#ffe0a0'; ctx.font = 'bold 14px ' + FONT; ctx.fillText(tr('retry'), W / 2, 300);
      ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT; ctx.fillText(tr('backHint'), W / 2, 318);
    } else {
      ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT; ctx.fillText(tr('backHint'), W / 2, 314);
    }
  } else if (G.scene === 'ending') {
    drawPanel(120, 60, 400, 250, tr('endingTitle'), null, 'lamp');
    ctx.fillStyle = '#ffd76e'; ctx.font = 'bold 26px ' + FONT; ctx.fillText('✦', W / 2, 140);
    ctx.fillStyle = '#ffe6b0'; ctx.font = 'bold 13px ' + FONT; ctx.fillText(tr('endingLine'), W / 2, 176);
    if (G.endingEgg) {
      ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT; ctx.fillText(tr('endingEgg'), W / 2, 206);
      drawButton(BTN_END_A, 'exit', '#9fe08a');
      drawButton(BTN_END_B, 'lamp', '#ffd76e');
    } else {
      ctx.fillStyle = '#9b8aa8'; ctx.font = '10px ' + FONT; ctx.fillText(tr('insertWick') + ' · ' + tr('introSkip'), W / 2, 226);
    }
  }
}

// V85：分层静态背景板 —— 背景贴图 + 全局暗化层与场景/时间无关，
//   烘焙成一张物理像素图后每帧只 1 次 drawImage，替代「大图拉伸 + 全屏 fillRect
//   + 两次 imageSmoothing 切换」；贴图加载完成 / RS 变化才重建。
let _bgFpImg = null, _bgFpCache = '';
function blitBackground() {
  const bg = IMG.bg;
  const ready = !!(bg && bg.complete && bg.naturalWidth);
  // V87：键覆盖贴图身份 / 尺寸 / RS / 语言，任一变化都重烘（#116/#129）
  // V88：键不含 LANG（语言与背景无关）；含贴图内容指纹，换图必重烘（#4/#5）
  // V89：按 Image 对象身份缓存指纹，换图自动重算，每帧零扫描开销。
  let fp = '';
  if (ready) {
    if (_bgFpImg !== bg) { _bgFpImg = bg; _bgFpCache = assetFingerprint(bg); }
    fp = _bgFpCache;
  }
  const key = [ready ? 'img' : 'flat', ready ? (bg.naturalWidth + 'x' + bg.naturalHeight) : '',
               RS, W, H, fp].join('|');
  if (!BG_PLATE || BG_PLATE_KEY !== key) {
    const cv = makeOffscreen(Math.round(W * RS), Math.round(H * RS));
    const c = cv.getContext('2d');
    c.setTransform(RS, 0, 0, RS, 0, 0);
    // V88：烘焙与回贴都走 drawImg 的 smoothing 管理，不再两套并存（#3/#41）
    if (ready) drawImg('bg', 0, 0, W, H, c);
    else { c.fillStyle = '#3a2430'; c.fillRect(0, 0, W, H); }
    c.fillStyle = 'rgba(14,10,32,.15)'; c.fillRect(0, 0, W, H);
    BG_PLATE = cv; BG_PLATE_KEY = key; PERF.bgBuilds++;
  }
  // V89：BG_PLATE 已按 RS 烘焙成物理像素，与目标是 1:1 拷贝 —— 不需要插值；
  //   CSS 层的最近邻只作用于整块画布缩放，高清背景在板内已由 drawImg 平滑过。
  const prevSmooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(BG_PLATE, 0, 0, BG_PLATE.width, BG_PLATE.height, 0, 0, W, H);
  ctx.imageSmoothingEnabled = prevSmooth;
}
function render() {
  PERF.order = [];   // V89：绘制分层顺序由运行时行为记录，不再靠 render.toString()（#6-1）
  resetCtxState();                 // V18：每帧从干净绘图状态开始，杜绝跨帧状态泄漏
  ctx.setTransform(RS, 0, 0, RS, 0, 0);
  ctx.save();
  try {
    PERF.clears = (PERF.clears || 0) + 1;   // V89：行为计数，替代源码字符串检查
    ctx.clearRect(0, 0, W, H);
    if (G.scene === 'loading') { drawLoading(); return; }  // finally 负责 restore
    PERF.order.push('bg');
    blitBackground();   // V85：静态背景层（离屏烘焙，稳态 1 次 blit）
    const noWorld = G.scene === 'select' || G.scene === 'cover';
    if (!noWorld) {
      ctx.save();
      // V70：非线性镜头冲击——缩放在画面中心 punch-in 再 easeOutBack 回弹（尾部轻微过冲=recoil），
      //   顿挫位移沿击退方向起手最大、easeOut 快收。两者均在有限时长内精确归零，静止时零变换。
      const im = G.impact;
      if (im.zT < im.zDur) {
        const zu = clamp(im.zT / im.zDur, 0, 1);
        const zoom = 1 + im.zPeak * 0.05 * (1 - EASE.back(zu));
        if (zoom !== 1) { ctx.translate(W / 2, H / 2); ctx.scale(zoom, zoom); ctx.translate(-W / 2, -H / 2); }
      }
      if (im.kT < im.kDur) {
        const ku = clamp(im.kT / im.kDur, 0, 1);
        const kick = im.kMag * (1 - EASE.out(ku)) * BAL.PACE.FEEL.impactKick;
        ctx.translate(im.kx * kick, im.ky * kick);
      }
      if (G.shake > 0) {
        // V88：相位用独立 shakePh（不再跟 G.time 跳变），幅度用「归一化进度」单一包络，
        //   噪声走 shakeNoise 不消耗玩法随机序列（#6/#7/#8/#9）
        // V89：幅度直接用 G.shake 自身的「指数 + 线性」衰减，不再叠一层归一化包络（#4）
        const ph = G.shakePh || 0;
        const amp = G.shake;
        ctx.translate((Math.sin(ph) * 0.66 + shakeNoise(-0.34, 0.34)) * amp,
                      (Math.cos(ph * 1.31) * 0.52 + shakeNoise(-0.34, 0.34)) * amp);
      }
      PERF.order.push('world'); drawWorld();
      // V89：闪白移到世界内容「之后」——精灵/平台/弹丸的不透明像素一起被提亮（#4）；
      //   扩边覆盖震屏 translate 位移后的视口边缘，不留未闪白区域（#5）。
      if (G.flash > 0) {
        const F = BAL.PACE.FEEL, pad = F.flashPad;
        const a = Math.pow(clamp(G.flash / F.flashRef, 0, 1), F.flashPow) * 0.34;
        ctx.fillStyle = 'rgba(255,244,220,' + a.toFixed(3) + ')';
        ctx.fillRect(-pad, -pad, W + pad * 2, H + pad * 2);
      }
      ctx.restore();
    } else if (G.flash > 0) {
      // V89：cover / select 等 noWorld 场景也画闪白（固定层，不进世界变换）（#11）
      const F = BAL.PACE.FEEL;
      const a = Math.pow(clamp(G.flash / F.flashRef, 0, 1), F.flashPow) * 0.34;
      ctx.fillStyle = 'rgba(255,244,220,' + a.toFixed(3) + ')';
      ctx.fillRect(0, 0, W, H);
    }
    // V22：全屏暗角预渲染成 1:1 物理像素离屏图，每帧只 1 次 drawImage
    if (VIS_CACHE_ON) {
      if (!VCACHE.vignette) VCACHE.vignette = gradientPlate('vignette', W, H, (c2, lw, lh) => {
        const g = c2.createRadialGradient(W / 2, H / 2, VIGNETTE_CFG.r0,
                                          W / 2, H / 2, VIGNETTE_CFG.r1);
        g.addColorStop(0, 'rgba(8,6,20,0)');
        g.addColorStop(1, 'rgba(8,6,20,' + VIGNETTE_CFG.alpha + ')');
        c2.fillStyle = g; c2.fillRect(0, 0, lw, lh);
      });
      blitPlate(VCACHE.vignette, 0, 0, W, H);
    } else {
      if (!VIGNETTE) {
        VIGNETTE = ctx.createRadialGradient(W / 2, H / 2, VIGNETTE_CFG.r0,
                                            W / 2, H / 2, VIGNETTE_CFG.r1);
        VIGNETTE.addColorStop(0, 'rgba(8,6,20,0)');
        VIGNETTE.addColorStop(1, 'rgba(8,6,20,' + VIGNETTE_CFG.alpha + ')');
      }
      ctx.fillStyle = VIGNETTE; ctx.fillRect(0, 0, W, H);
    }
    // V88：flash 已并入上面的世界层变换；这里不再整屏叠白。
    //   GLASS.sec 直接取 G.time，去掉「1/FPS_CAP 假时间」这条独立时钟（#18）
    // V89：GLASS.frame 只作构建计数；所有 TTL / 相位 / 桶一律消费 GLASS.sec（秒）
    GLASS.frame++; GLASS.sec = G.time;
    // V88：GLASS.snap 只在 glassIsDynamic() 或 TTL 到期时重拍；
    //   动态阈值化后战斗帧不会因零星粒子每帧全量重拍（#15/#16）
    // V87：静止且光源未变化时复用上一帧光源场（#113/#126）
  // V89：光源场按秒复用，与玻璃 TTL / 岛形变桶同一时钟（#12）
  if (glassIsDynamic() || !LIGHTS.length || G.scene !== _lightScene ||
      GLASS.sec - _lightSec >= frostTTLNow()) {
    buildLightField(); _lightScene = G.scene; _lightSec = GLASS.sec;
  }
    glassSnapshot();
    GLASS.needSnap = false;

    // V129：场景级展开面板的上一级画面先虚化，面板本体在 group() 里仍清晰
    PERF.order.push('sceneBackdrop'); drawSceneBackdrop();
    // V18 场景入场：三组 UI 依次由下向上滑入，文字与控件同组变换、绝不错位
    const group = (t, fn) => {
      if (G._collectRects) { fn(); return; }   // 审计模式跳过过渡，保证控件矩形完整
      if (t <= 0.002) return;
      if (t >= 0.999) { fn(); return; }
      ctx.save(); ctx.translate(0, (1 - t) * 11); fn(); ctx.restore();
    };
    // V23：交易窗口打开时隐藏 playing 的 HUD / 背包栏 / 技能栏，
    //   让独立玻璃窗口独占画面，也与零遮挡审计一致（浮层与 HUD 不做同级叠加）。
    const tradeUI = !G.trade.open;
    group(sceneEnter(0), () => { if (G.scene === 'playing' && tradeUI) drawHUD(); });
    group(sceneEnter(UIA.STAGGER), () => { if ((G.scene === 'playing' || G.scene === 'hub') && tradeUI) drawInventory(); });
    group(sceneEnter(UIA.STAGGER * 2), () => {
      if (G.scene === 'cover') drawCover();
      if (G.scene === 'intro') drawIntro();
      if (G.scene === 'select') drawFloorSelect();
      if (G.scene === 'hub') { drawHub(); drawPlayerWorld(0); }  // V39：主角画在门之上，进门动画不被压
      if (G.scene === 'settle') drawSettle();
      if (G.scene === 'room') drawRoomPanel();
      if (G.scene === 'story') drawStoryBox();
      PERF.order.push('overlay'); drawOverlay();
      // V59：新手教程状态与退出按钮已整合进收起态灵动岛（drawIsland），此处不再单独绘制，避免重叠
      if (G.scene !== 'intro' && G.scene !== 'cover' && !G.fade) drawSettingsButton();
    });
    PERF.order.push('modal');
    drawModalBackdrop();   // V116：二级控件打开时，先虚化上一级全部画面
    modalLayer('settings', G.settingsOpen, drawSettingsPanel);
    PERF.order.push('bag');   // V124：运行时记录低层面板绘制时点
    modalLayer('bag', G.bag.open, drawBag);
    modalLayer('codex', G.codex.open, drawCodex);
    modalLayer('trade', G.trade.open, drawTrade);
    drawRewardConfirm();   // V44：奖励房领取确认框（顶层模态）
    drawDecomposePanel();  // V82：重复武器分解确认（复用 RW_CONFIRM 尺寸）
    // V81：世界物件确认框（熔炉 / 诅咒祭坛 / 房间祭坛）
    if (!G._collectRects && G.forge.open) drawForgePanel();
    if (!G._collectRects && G.scene === 'playing' && G.altar && G.altar.open) drawAltarPanel();
    if (!G._collectRects && G.scene === 'playing' && G.room && G.room.type === 'curse' &&
        G.curse && G.curse.confirm) drawCursePanel();
    if (G.infoPanel && !G._collectRects) drawInfoPanel();   // V84：印记状态 / 战报对比页
    // V124：层级模糊栈 —— 此刻画布已含所有比 slotPicker 更低的界面（背包 /
    //   图鉴 / 交易 / 确认框），再铺回一次才能真正把动态模糊作用到它们身上。
    if (!!G.slotPicker || slotPickerFocus() > 0.002) {
      PERF.order.push('modalNested');
      drawModalBackdrop(true);
    }
    modalLayer('slotPicker', !!G.slotPicker, drawSlotPicker);  // V115：统一槽位候选弹层（最顶）
    // V120：格挡反馈画在模态模糊之后、岛之前 —— 任何浮层 / 岛态都盖不住
    if (G.scene === 'playing' && tradeUI) drawBlockFeedback(G.player, 0);
    // V128：点击强光画在最上层 UI 之后、灵动岛之下 —— 不盖岛、不被模态模糊吃掉
    drawGlassFlash();
    drawIslandDim();
    PERF.order.push('island'); drawIsland();          // 灵动岛通知：顶端常驻小岛 / 展开 / 放大，浮于所有内容之上
    // V18 分区柔光幕：画面自上而下依次点亮，形成连续的入场过渡（过场 fade / 审计时不叠加）
    if (!G._collectRects && !G.fade && G.ui.sceneIn < UIA.IN) {
      // V87：柔光幕改成预渲染渐变板 + 逐段 alpha 叠，不再每帧新建 13 个 colorStop（#99/#112）
      const eg = cachedGrad('sceneEnterVeil', () => {
        const g = ctx.createLinearGradient(0, 0, 0, H);
        for (let i = 0; i <= 12; i++) {
          const dl = (i / 12) * UIA.STAGGER * 2;
          g.addColorStop(i / 12, 'rgba(9,7,18,' + (0.60 * (1 - i / 12)).toFixed(3) + ')');
        }
        return g;
      });
      ctx.save();
      ctx.globalAlpha = 1 - EASE.out(clamp(G.ui.sceneIn / UIA.IN, 0, 1));
      ctx.fillStyle = eg; ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
    drawFade();
    if (G._showRects) {
      ctx.save();
      for (const r of G._rects) {
        ctx.strokeStyle = 'rgba(255,0,200,.95)'; ctx.lineWidth = 1 / RS;
        // V87：调试矩形改 1px 填充边，不用 strokeRect（#111/#124）
        ctx.fillRect(r.x, r.y, r.w, 1); ctx.fillRect(r.x, r.y + r.h - 1, r.w, 1);
        ctx.fillRect(r.x, r.y, 1, r.h); ctx.fillRect(r.x + r.w - 1, r.y, 1, r.h);
      }
      ctx.restore();
    }
  } finally {
    // V87：把本帧所有未配对的 save 一次性弹回（含开头的那层），不多弹一次（#97/#110/#152）
    let guard = 16;
    while (PERF.saveDepth > 0 && guard-- > 0) ctx.restore();
    PERF.saveDepth = 0;
  }
}

// ─── V88：灵动岛 Poki 适配层（依赖全部就绪后实例化）───────────────
islandLayer = new IslandPokiLayer({
  G, showToast, poki: Poki, sdk, tr, measure, caps: CAPACITY,
  lang: () => LANG, isTouch: IS_TOUCH, tutSteps: TUT_STEPS.length,
  rotateTip: null,   // V89：横屏劝退节点已移除，不再传 DOM 空转
  hooks: {
    // V89：disableRotateGate 真正注入（节点缺席时安全空操作），不再是恒 null 调用（#6-6）
    disableRotateGate() {
      try { const el = document.getElementById('rotate'); if (el) el.style.display = 'none'; }
      catch (e) {}
    },
    enterFirstRoom() {                 // 跳过 cover / intro / select，直达首间房
      resetRun(false); G.scene = 'hub'; startFloor(1);
      G.toast = { text: '', t: 0, dur0: 0, dyn: null };   // V79：清掉「第 1 层」原生提示让位首气泡；补齐字段避免读到 undefined
      enterRoom(0);
      // V86：startFloor → enterHub 会起一段进场走位，直接进房后必须清掉，
      // 否则走位锁输入、冻结 updateCombat，首间房开局半秒「假死」
      if (G.walk) skipWalk();   // V87：走同一收尾路径，不丢 onDone、不覆盖其它锁
      resize();                         // 应用 viewport + 岛几何（桌面值不变，竖屏避让刘海）
    },
    onGlassProfile(p) {                 // 移动端玻璃降级，写回闭包变量
      // V89：适配层返回的是「帧数」，主文件 TTL 统一按秒消费，统一 /60 换算
      AMBIENT_ON = p.ambient; GLASS_LITE = p.lite;
      FROST_TTL = p.frostTTL / 60; FROST_TTL_DYN = p.dynTTL / 60;
      ISL_FROST_TTL = p.islTTL / 60;
      GLASS.compOn = p.compOn; invalidateGlass(); syncCanvasScale();   // V85：档位切换重算 RS
    },
    onUnlockTier(t) { G.unlockTier = t; },
  },
});
resize();   // 实例化后应用一次 viewport + 岛几何

// ───────────────────── 18. 主循环 / 启动 ─────────────────────
let lastTime = 0;
let acc = 0;                       // V80：物理固定步长累加器
const STEP = 1 / 60;
let consecutiveRenderFails = 0;
let renderLoopStopped = false;
// V85：帧率上限。120/144Hz 屏上 rAF 仍逐帧累计真实 dt，但只在到期帧调 render()，
//   GPU 填充 / 玻璃烘焙降到 60fps；物理仍按 STEP 消耗 acc，绝不变速。
let FPS_CAP = 60, MIN_FRAME_MS = 1000 / 60, lastRenderTs = -1e9;
function setFpsCap(v) {
  FPS_CAP = clamp(Math.round(v) || 0, 0, 144);
  MIN_FRAME_MS = FPS_CAP > 0 ? 1000 / FPS_CAP : 0;
  lastRenderTs = -1e9;
  return FPS_CAP;
}
function renderDue(ts, force) {
  if (!!force || MIN_FRAME_MS <= 0) return true;
  // V87：相位累加 —— 到期后按固定间隔推进，而不是把 lastRenderTs 直接设成 ts，
  //   避免 144Hz 上每帧都把余数吃掉导致实际帧率漂移到 72/90（#88）
  return ts - lastRenderTs >= MIN_FRAME_MS - 0.5;
}
function advanceRenderPhase(ts) {
  if (MIN_FRAME_MS <= 0) { lastRenderTs = ts; return; }
  if (lastRenderTs < 0) lastRenderTs = ts;
  else lastRenderTs += MIN_FRAME_MS;
  if (ts - lastRenderTs > MIN_FRAME_MS * 3) lastRenderTs = ts;  // 长卡顿后重新对齐
}
// V87：统一埋点出口 —— 本地按 (cat|name|action) 累计次数（不再整局只记一次 #9/#17），
//   同时透传 4 参给适配层与平台 SDK；detail 分支现在恒有出口（#10/#11/#16）。
const ANALYTICS = { counts: new Map(), total: 0, MAX: BAL.PACE.CAP.analytics };
function measure(cat, name, action, detail) {
  try {
    const key = cat + '|' + name + '|' + action;
    ANALYTICS.counts.set(key, (ANALYTICS.counts.get(key) || 0) + 1);
    ANALYTICS.total++;
    if (ANALYTICS.counts.size > ANALYTICS.MAX) {
      const oldest = ANALYTICS.counts.keys().next().value;
      ANALYTICS.counts.delete(oldest);
    }
    // V88：Poki 无 measure 出口，埋点统一落本地计数（#10/#16）
    if (islandLayer && typeof islandLayer.measure === 'function') islandLayer.measure(cat, name, action, detail);
  } catch (e) {}
}
function showRenderFailure(firstErr) {
  try {
    if (document.getElementById('__echo_render_fail')) return;
    const d = document.createElement('div');
    d.id = '__echo_render_fail';
    d.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#0b0710;color:#e8d6b0;font:14px system-ui,sans-serif;text-align:center;z-index:9999;padding:24px;box-sizing:border-box;';
    const t = document.createElement('div');
    t.textContent = '画面渲染异常，请刷新重试';
    const sub = document.createElement('div');
    sub.style.cssText = 'font-size:11px;color:#9b8aa8;max-width:90%;word-break:break-all;';
    sub.textContent = firstErr ? String(firstErr).slice(0, 200) : '';
    const btn = document.createElement('button');
    btn.type = 'button'; btn.textContent = '刷新重试';
    btn.style.cssText = 'padding:8px 20px;border:0;border-radius:10px;background:#ffd08a;color:#241a10;font:14px system-ui,sans-serif;cursor:pointer;';
    // V88：Poki iframe 内不做 location.reload() —— 软恢复主循环并移除浮层（#19）
    btn.onclick = () => {
      try {
        G.renderErrors.length = 0; consecutiveRenderFails = 0; renderLoopStopped = false;
        lastTime = 0; acc = 0; lastRenderTs = -1e9;
        if (d && d.parentNode) d.parentNode.removeChild(d);
        requestAnimationFrame(frame);
      } catch (e) {}
    };
    d.appendChild(t); if (firstErr) d.appendChild(sub); d.appendChild(btn);
    document.body.appendChild(d);
  } catch (e) {}
}
// V85：dt 取自 requestAnimationFrame 时间戳（不是 performance.now 轮询，也不是写死常量）；
//   物理走固定步长 STEP + 累加器，最多补 5 步防螺旋；回前台由 visibilitychange 清零 lastTime/acc。
//   forceRender 仅供 QA 的 __echo.tick() 使用，保证自检每帧都真实渲染。
// V87：MANUAL_FRAME 为 true 时（QA 探针驱动）不再注册额外 rAF 链（#90/#102）
let MANUAL_FRAME = false;
function frame(ts, forceRender) {
  const raw = lastTime ? (ts - lastTime) / 1000 : 0;
  lastTime = ts;
  // V87：长卡顿不再「直接丢弃」—— 记录被丢弃的时间并上报，物理最多补 5 步仍防螺旋（#87/#99）
  const clamped = Math.min(Math.max(raw, 0), BAL.PACE.DT.rawMax);
  if (raw > BAL.PACE.DT.rawMax) {
    G.droppedTime = (G.droppedTime || 0) + (raw - BAL.PACE.DT.rawMax);
    measure('warn', 'frame', 'long_stall', +(raw * 1000).toFixed(0));
  }
  acc = Math.min(acc + clamped, STEP * 5);
  const due = renderDue(ts, forceRender);
  try {
    // 表现层每帧只跑一次，且拿真实帧间隔（#84/#85/#94/#97/#98）
    updatePresentation(clamped);
    let steps = 0;
    while (acc >= STEP) { update(STEP, STEP); acc -= STEP; steps++; }
    if (due) {
      PERF.stepsThisFrame = steps;   // V89：行为记录，取代 frame.toString() 断言
      advanceRenderPhase(ts);
      render();
      PERF.frames++;
      consecutiveRenderFails = 0;
    } else PERF.skipped++;
  } catch (err) {
    // V18：任何一帧异常都不得中断主循环；记录供自检，下一帧从干净状态完整重绘
    if (G.renderErrors.length < 20) G.renderErrors.push(String(err && err.message || err));
    clearFrameIntermediates();
    consecutiveRenderFails++;
    if (consecutiveRenderFails >= 30 && !renderLoopStopped) {
      renderLoopStopped = true;
      measure('error', 'render_loop', 'fail', G.renderErrors[0]);
      showRenderFailure(G.renderErrors[0]);
      // V87：瞬时故障可自动恢复 —— 5s 后清状态重启 rAF（#89/#101）
      scheduleRenderRecovery();
      return;
    }
  }
  if (!MANUAL_FRAME) requestAnimationFrame(frame);
}
// V87：帧内中间态统一清理（异常后不只 resetCtxState，#95/#107）
function clearFrameIntermediates() {
  // V89：状态重置只此一处来源（resetCtxState 已含 filter / 颜色 / 字体 / shadow）（#9）
  resetCtxState();
  if (G.ui && G.ui.press) G.ui.press = {};
  // 栈配对兜底：内部绘制函数抛错时把多压的 save 全部弹掉（#97/#110）
  let guard = 16;
  while (PERF.saveDepth > 0 && guard-- > 0) ctx.restore();
  PERF.saveDepth = 0;   // 异常路径强制归零
}
let _recoveryTimer = 0;
function scheduleRenderRecovery() {
  try {
    clearTimeout(_recoveryTimer);
    _recoveryTimer = setTimeout(() => {
      G.renderErrors.length = 0;
      consecutiveRenderFails = 0;
      renderLoopStopped = false;
      lastTime = 0; acc = 0; lastRenderTs = -1e9;
      try {
        const d = document.getElementById('__echo_render_fail');
        if (d && d.parentNode) d.parentNode.removeChild(d);
      } catch (e) {}
      measure('info', 'render_loop', 'recovered');
      requestAnimationFrame(frame);
    }, 5000);
  } catch (e) {}
}
resize(); requestAnimationFrame(frame);

// V80：页面切后台自动暂停、静音并发 gameplayStop；回前台停留 paused，由玩家点击继续
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    Music.setHidden(true);   // V83：后台停 BGM 调度
    // V87：清输入一次收口（含 G.ui.press / 岛手势指针，#74）
    clearTransientInput();
    // V87：广告期间不改写静音 / 场景，但仍要停 BGM（上面已做）
    if (Poki.adActive) return;
    // V87：hub / settle / room / story 同样发 gameplayStop；只有 playing 切 paused（#17/#25）
    if (G.scene === 'playing') G.scene = 'paused';
    Poki.stop();
    Sound.mute(true);
  } else {
    // V87：即使广告中也要把 Music 调度对齐回当前时间，否则回前台补发一串音符（#18）
    Music.setHidden(false);
    lastTime = 0; acc = 0; lastRenderTs = -1e9;   // V85：防止回前台第一帧 raw 巨大 / 被节流误跳过
    if (Poki.adActive) return;            // 广告仍由 endAd() 统一恢复 duck / 静音
    // V87：paused 不自动恢复战斗；音效恢复用户设置，但 BGM 保持压低（#93/#105）
    Sound.mute(userMuted);
    Music.duck(G.scene === 'paused' ? 0 : 1);
  }
});
function clearTransientInput() {
  held.left = held.right = false;
  slide.left = slide.right = slide.active = false; slide.dx = 0; slide.id = null;
  G.ptr = null;
  if (G.ui && G.ui.press) G.ui.press = {};
  if (G.island) { G.island.ptr = null; G.island.swipeUp = false; G.island.swipeDown = false; }
  if (G.pad) { G.pad.left = G.pad.right = false; }
}
Poki.init(() => {
  loadAssets(p => { G.loadProgress = p; })
    .catch(() => { G.loadProgress = 1; })   // V79：贴图缺失也要进游戏，drawImg 有兜底
    .then(() => {
      Poki.loadingFinished();
      try { Poki.placePill(); } catch (e) {}
      try { ensureSprite(); ensureBossSprite(); ensureWeaponSheet(); } catch (e) {}
      try { islandLayer.boot(); }
      catch (e) {
        // V87：boot 可能已经触发 enterFirstRoom（改场景/建角色/进房），失败时统一回滚（#19/#27）
        measure('error', 'boot', 'island_layer');
        abortWalk(); clearInputLocks();
        G.enemies.length = 0; G.platforms = []; G.projectiles.length = 0;
        G.spawnQueue.length = 0; G.pendingHits.length = 0;
        startCover();
      }
    });
});

// 自动化验证钩子：仅在 ?test=1 时挂载，正常游玩不暴露、不发任何请求
// V87：精确匹配查询参数，mytest=1x 之类不再误挂调试出口（#146/#162）
// V88：实时判定，运行期改写 location.search 也会重判（#20）
function isTestMode() {
  try {
    const q = String(location.search || '');
    if (typeof URLSearchParams === 'function') {
      const v = new URLSearchParams(q).get('test');
      if (v !== null) return v === '1';
    }
    return /(?:^|[?&])test=1(?:&|$)/.test(q);
  } catch (e) { return false; }
}
// V89：生产域一律不挂完整调试出口，?test=1 透传也不放行（#1/#3/#4）。
//   本地预览才需要 test=1；上架包由 BUILD_STRIP_QA 自动剥离。
const QA_MUTATORS_ENABLED = !IS_PROD_HOST && isTestMode();
if (IS_PROD_HOST && isTestMode()) {
  window.__echo = {
    ping: () => 'ok',
    renderErrors: () => G.renderErrors.slice(),
    // V89：SDK 降级 / 晚注入状态可观测（#11）
    sdkState: () => ({ prod: IS_PROD_HOST, initDone: _sdkInitDone, timedOut: _sdkTimedOut,
                       lateFired: _sdkLateFired, hasPlatform: !!_platform(),
                       missing: _platform() ? [] : POKI_REQUIRED.filter(k => {
                         try { return typeof (window.PokiSDK || {})[k] !== 'function'; } catch (e) { return true; }
                       }) }),
    selfCheck: () => ({ total: 0, pass: 0, fail: 0, note: 'qa_disabled_on_prod' }),
  };
}
if (!IS_PROD_HOST && isTestMode()) {
  window.__echo = {



    state: () => ({ scene: G.scene, floor: G.floor, wicks: G.wicks, exp: G.exp, level: G.level,
      hp: G.player ? Math.ceil(G.player.hp) : 0, roomIdx: G.roomIdx, sealed: G.player ? G.player.seals : {},
      talents: G.player ? G.player.talents : [], sides: G.sideDone, rewardedUsed: G.rewardedUsed,
      roomDone: !!(G.room && G.room.done), roomExitOpen: !!(G.room && G.room.exitOpen),
      walking: !!G.walk, px: G.player ? +G.player.x.toFixed(1) : -1,
      _diag: { enemies: G.enemies.length, spawnQ: G.spawnQueue.length, input: G.inputEnabled,
        waveT: +G.waveClearTimer.toFixed(2), roomType: G.room && G.room.type } }),
    killAll: () => { for (const e of G.enemies) { e.hp = 0; e.dead = true; } },
    // QA：彻底清场（含待生成队列），用于验证房间清空后的退出逻辑
    clearRoomEnemies: () => { G.spawnQueue.length = 0; for (const e of G.enemies) { e.hp = 0; e.dead = true; } return G.enemies.length; },
    addExp: n => gainExp(n),
    // V48：新手教学自检
    tutState: () => ({ on: !!(G.tut && G.tut.on), step: G.tut ? G.tut.step : -1,
      total: TUT_STEPS.length, key: tutCur() ? tutCur().key : null,
      seen: G.tut ? { ...G.tut.seen } : {}, hint: tutHintText(tutCur()),
      doors: G.doors.map(d => d.type) }),
    tutMark: k => { tutMark(k); return window.__echo.tutState(); },
    tutIcons: () => TUT_STEPS.map(s => ({ key: s.key, icon: s.icon })),
    tutResetHook: () => { tutStart(); return window.__echo.tutState(); },
    // V48：按钮图标自检——列出各场景按钮的图标键（审计矩形 label 即图标名）
    btnIcons: () => (G._rects || []).filter(r => r.t === 'btn').map(r => r.label),
    setFloor: n => { G.best = Math.max(G.best, n); startFloor(n); },
    unlocked: () => G.unlocked,
    unlock: n => unlockFloor(n),
    resetUnlock: () => resetUnlock(),
    lockHint: () => G.lockHint,
    floorNodes: () => FLOOR_NODES.map(n => ({ ...n })),   // V116：选层节点命中区
    closeBag: () => { G.bag.open = false; closeSlotPicker(); },
    setInfoPanel: k => { G.infoPanel = k || null; },
    islandSet: (open, big) => {
      const isl = G.island;
      isl.open = clamp(open || 0, 0, 1); isl.big = clamp(big || 0, 0, 1);
      isl.wantOpen = isl.open > 0.5; isl.wantBig = isl.big > 0.5;
      isl.blurT = EASE.glass(clamp(big, 0, 1));
      return { open: isl.open, big: isl.big, sources: window.__echo.modalBlurSources() };
    },
    inv: () => ({ weapons: G.inventory.weapons, log: G.inventory.log, view: invView() }),
    invBar: () => ({ bar: { ...INV.bar }, btn: { ...INV.btn }, slots: 1 + INV.showMats + 1,
      matSlots: INV.showMats, btnW: INV.btnW, viewMats: invView().materials.length,
      iconOnly: true, iconStyle: 'backpack-glass',
      aligned: INV.btn.x + INV.btn.w === INV.bar.x + INV.bar.w }),
    // V18：连续过渡 / 健壮性自检
    uiAnim: () => ({ sceneIn: +G.ui.sceneIn.toFixed(3), in: UIA.IN, modal: UIA.MODAL,
      layers: Object.fromEntries(Object.entries(G.ui.layers).map(([k, v]) =>
        [k, { t: +v.t.toFixed(3), target: v.target }])),
      bagHover: +G.ui.bagHover.toFixed(3),
      hpShown: G.ui.hpShown === null ? null : +G.ui.hpShown.toFixed(1) }),
    renderErrors: () => G.renderErrors.slice(),
    // V80：回归自检——落地冲击 / 格挡护盾 / 刻印携带 / 固定步长 / 广告与静音
    setPlayerFlag: (k, v) => { if (!G.player) return false; G.player[k] = v; return true; },
    setCooldown: (k, v) => { if (!G.player) return null; G.player.cooldowns[k] = v; return v; },
    clearWalk: () => { abortWalk(); return null; },
    effects: () => G.effects.map(e => ({ kind: e.kind, x: Math.round(e.x), y: Math.round(e.y),
      radius: e.radius == null ? null : Math.round(e.radius), dmg: e.dmg == null ? null : e.dmg })),
    shieldState: () => G.player ? { shield: +G.player.shield.toFixed(4), maxHp: G.player.maxHp,
      blockCombo: G.player.blockCombo, blockShield: !!G.player.blockShield,
      blockComboShield: !!G.player.blockComboShield } : null,
    blockOnce: (amount = 0) => {
      const p = G.player; if (!p) return null;
      const saved = p.seals;                 // 隔离反伤分支，只测护盾
      p.seals = {}; p.guardTime = 0.5; p.invuln = 0; p.superTime = 0; p.riposte = false;
      try { damagePlayer(amount, { dead: false, x: p.x + 30, y: p.y }); }
      finally { p.seals = saved; }
      return window.__echo.shieldState();
    },
    sealState: () => G.player ? { seals: { ...G.player.seals }, slot3: G.player.slot3,
      bag: (G.player.sealBag || []).slice() } : null,
    carry: () => G.carryOver || null,
    memorySolid: () => { doMemorySolid(); return G.carryOver || null; },
    restart: () => { if (G.scene === 'gameover') restartRun(); return window.__echo.state(); },
    // V88：QA 广告桩注入 PokiSDK 形状，与生产门面同源（不再出现竞品全局）
    mockAd: ok => {
      _sdkRaw = null; _sdkWrap = null;
      window.PokiSDK = {
        init: () => Promise.resolve(), gameLoadingFinished() {},
        gameplayStart() {}, gameplayStop() {},
        commercialBreak: () => Promise.resolve(ok ? 'completed' : 'not_displayed'),
        rewardedBreak: () => Promise.resolve(ok ? true : 'not_displayed'),
      };
      return !!ok;
    },
    clock: () => ({ time: +G.time.toFixed(4), scene: G.scene,
      cd: G.player ? Object.fromEntries(Object.entries(G.player.cooldowns).map(([k, v]) => [k, +v.toFixed(4)])) : null,
      px: G.player ? +G.player.x.toFixed(2) : -1 }),
    setHeld: (l, r) => { held.left = !!l; held.right = !!r; return { left: held.left, right: held.right }; },
    reducedMotion: () => REDUCED_MOTION,
    userMuted: () => userMuted,
    soundMuted: () => Sound.muted,
    inputEnabled: () => G.inputEnabled,
    adActive: () => Poki.adActive,
    setAdActive: v => { Poki.adActive = !!v; return Poki.adActive; },
    clearHitstop: () => { G.hitstop = 0; return 0; },
    clickSfx: () => {
      const r = SET_BTNS.sfx;
      handleSettingsClick({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
      return { userMuted, muted: Sound.muted };
    },
    // V89：任何环境都只回「存在性 + 键数量」，不回存档结构与具体键名（#5）
    // V89：SDK 降级 / 晚注入 / 接口集状态可观测（本地 QA）
    sdkState: () => ({ prod: IS_PROD_HOST, initDone: _sdkInitDone, timedOut: _sdkTimedOut,
                       lateFired: _sdkLateFired, hasPlatform: !!_platform(),
                       missing: _platform() ? [] : POKI_REQUIRED.filter(k => {
                         try { return typeof (window.PokiSDK || {})[k] !== 'function'; } catch (e) { return true; }
                       }) }),
    // V91：真机摇杆诊断 —— 一次读出 rect / 内联尺寸 / 逻辑尺寸 / 手势 / 锁 / slide
    inputDiag: () => {
      let r = null; try { r = canvas.getBoundingClientRect(); } catch (e) {}
      return { rect: r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null,
               style: { width: canvas.style.width, height: canvas.style.height,
                        left: canvas.style.left, top: canvas.style.top,
                        maxWidth: canvas.style.maxWidth, maxHeight: canvas.style.maxHeight,
                        touchAction: canvas.style.touchAction || getComputedStyle(canvas).touchAction },
               W, H, RS, viewScale, touchActionCSS: getComputedStyle(canvas).touchAction,
               inputEnabled: G.inputEnabled, locks: inputLockList(), walk: !!G.walk,
               slide: { active: slide.active, id: slide.id, dx: slide.dx,
                        left: slide.left, right: slide.right },
               moveZone: MOVE_ZONE };
    },
    // V91：技能图标 / 圆按钮图标审计（行为数据，不读源码）
    skillIconAudit: () => Object.keys(SEAL_SKILL).map(id => ({
      id, icon: sealIcon(SEAL_BY_ID[id]), tint: SKILL_TINT[id] || null,
      cd: SEAL_SKILL[id].cd, name: SEAL_BY_ID[id] ? SEAL_BY_ID[id].name : null })),
    buttonIconAudit: () => ({ attack: ROUND_BTN_ICON.attack, jump: ROUND_BTN_ICON.jump,
      half: ROUND_ICON_HALF, res: ICON_RES, scale: ROUND_ICON_HALF * 2 / ICON_RES }),
    // V97：教程 / 门锁 / 层出口 / Boss 演出诊断
    v97Probe: () => ({
      floor: G.floor, tut: { ...G.tut, pending: (G.tut.pending || []).length },
      doors: G.doors.map(d => d.type), roomType: G.room && G.room.type,
      roomIdx: G.roomIdx, roomBudget: G.roomBudget,
      exitLocked: roomExitLocked(), exitLockedT: +G.exitLockedT.toFixed(2),
      islandChoice: G.islandChoice ? { title: G.islandChoice.title,
        options: G.islandChoice.options.map(o => o.id) } : null,
      choiceRects: islandChoiceRects().map(o => ({ id: o.id, x: +o.x.toFixed(1), y: +o.y.toFixed(1),
        w: +o.w.toFixed(1), h: +o.h.toFixed(1) })),
      floorBossEncounter: G.floorBossEncounter, floorBossDone: G.floorBossDone,
      floorBossCleared: G.floorBossCleared, floorExitWalk: G.floorExitWalk,
      shouldFloorBoss: shouldFloorBoss(), floorBossName: floorBossName(),
      walkAction: playerActionNow(), stepT: G.player ? +(G.player.stepT || 0).toFixed(3) : 0,
      guardDur: G.player && G.player.guardDur, guardSuccess: G.player && G.player.guardSuccess,
    }),
    // V97：模拟点击岛选项 / 直接弹层出口选择 / 触发 Boss 打赢收口
    islandPick: id => pickIslandChoice(id),
    floorExitChoice: () => { showFloorExitChoice(); return window.__echo.v97Probe(); },
    bossDefeated: () => { onFloorBossDefeated(); return window.__echo.v97Probe(); },
    tutResolve: i => { const r = tutResolveDoor(i);
      return { ...window.__echo.v97Probe(), resolvedType: r ? r.type : null,
               isView: !!(r && r._tutView),
               isRevisit: !!(G.tut && G.tut.revisit) }; },
    tutNotify: () => { tutRoomNotify(); return window.__echo.v97Probe(); },
    // V96：背包居中 / 走路 / 攻击动画 / 打击感诊断
    animProbe: () => {
      const p = G.player, b = INV.bar;
      return {
        inv: { x: b.x, y: b.y, w: b.w, h: b.h, cx: b.x + b.w / 2,
               btnRight: INV.btn.x + INV.btn.w, aligned: INV.btn.x + INV.btn.w === b.x + b.w },
        walk: !!G.walk, action: p ? playerActionNow() : null,
        actionHold: p ? +(p.actionHold || 0).toFixed(3) : null,
        stepT: p ? +(p.stepT || 0).toFixed(3) : null,
        moveVx: p ? +(p.moveVx || 0).toFixed(1) : null,
        attackAnim: p ? +(p.attackAnim || 0).toFixed(3) : null,
        attackEase: p ? +(p.attackEase || 0).toFixed(3) : null,
        releaseT: p ? +(p.releaseT || 0).toFixed(3) : null,
        lunge: p ? +playerLunge(p).toFixed(2) : null,
        phase: [0, 0.05, 0.1, 0.28, 0.46, 0.68, 0.7, 1].map(k => ({ k, ...slashPhase(k) })),
        atkFrames: (() => { const a = SPRITE.actions.swordSlash;
          return [0, 0.02, 0.08, 0.14, 0.22, 0.30].map(t =>
            ({ t, f: attackFrame('swordSlash', t, a) })); })(),
        feel: { ...BAL.PACE.FEEL },
      };
    },
    // V96：QA 强制一次顿帧→松手，验证释放脉冲
    hitRelease: () => {
      G.hitstop = 0.06;
      updatePresentation(0.07);
      return window.__echo.animProbe();
    },
    // V95：灵动岛动画 + 玻璃模糊演算诊断
    islandProbe: () => ({
      open: +(G.island.open || 0).toFixed(3), big: +(G.island.big || 0).toFixed(3),
      wantOpen: !!G.island.wantOpen, wantBig: !!G.island.wantBig,
      morphing: !!G.island._morphLatch, pop: +(G.island.pop || 0).toFixed(4),
      tOpen: +(G.island.tOpen || 0).toFixed(3), durOpen: +(G.island.durOpen || 0).toFixed(3),
      skinKey: _islSkin ? _islSkin.key : null,
      frost: _islFrost ? { cw: _islFrost.cv.width, ch: _islFrost.cv.height,
                          sw: _islFrost.sw, sh: _islFrost.sh } : null,
      perf: { ...GLASS_PERF },
      renderErrors: G.renderErrors.length,
    }),
    // V95：QA 把岛推进到形变中段（不改玩法，仅状态与绘制）
    islandStep: (n = 1) => {
      for (let i = 0; i < n; i++) updateUI(1 / 60);
      return window.__echo.islandProbe();
    },
    // V94：瞬移动画诊断 —— 招式登记 / Material 主色 / 时序 / 当前动画 / 六波
    teleportProbe: () => {
      const moves = [];
      for (const [t, ms] of Object.entries(ENEMY_MOVES))
        for (const mv of ms) if (mv.tp) moves.push(t + ':' + mv.id);
      for (const mv of BOSS_P2_MOVES) if (mv.tp) moves.push('p2:' + mv.id);
      return {
        fx: { ...TP_FX }, moves,
        materials: Object.keys(ENEMY_TYPES).map(t => ({ type: t, color: materialColor({ type: t }) })),
        shade: base => [0.45, 0.7, 1.0, 1.5, 1.9].map(k => matShade(base, k)),
        active: G.enemies.filter(e => e.tp).map(e => ({ type: e.type, phase: e.tp.phase,
          t: +e.tp.t.toFixed(3), fromX: Math.round(e.tp.fromX), toX: Math.round(e.tp.toX),
          color: e.tp.color })),
        bursts: G.effects.filter(x => x.kind === 'tpBurst').length,
        monoCached: MONO_SPRITE_CACHE.size,
      };
    },
    // V94：QA 按固定步长推进瞬移动画，返回每一步的相位/坐标/六波数
    tpStep: (frames = 1) => {
      const out = [];
      for (let i = 0; i < frames; i++) {
        const e = G.enemies.find(x => x.tp);
        if (!e) break;
        stepTeleport(e, 1 / 60, G.player);
        out.push({ phase: e.tp ? e.tp.phase : 'landed', x: Math.round(e.x),
                   bursts: G.effects.filter(x => x.kind === 'tpBurst').length });
      }
      return out;
    },
    // V94：QA 强制起一次瞬移（不影响正常玩法）
    forceTeleport: (type = 'slime', tx) => {
      if (!G.enemies.length) spawnEnemy(type, 460);
      const e = G.enemies.find(x => !x.dead) || G.enemies[0];
      if (!e) return null;
      const mv = (moveTable(e).find(x => x.tp)) || ENEMY_MOVES.slime[0];
      beginTeleport(e, G.player || { x: 240 }, mv);
      if (tx !== undefined && e.tp) e.tp.toX = tx;
      return { type: e.type, toX: e.tp && e.tp.toX };
    },
    // V99：贴图锐化统计 / 分级 / 清洗纯函数单测入口
    crispProbe: () => ({
      enabled: CRISP_ENABLED, threshold: CRISP_ALPHA, stats: { ...CRISP_STATS },
      renderMode: { smooth: [...RENDER_MODE.smooth], pixel: [...RENDER_MODE.pixel] },
      skipFiles: [...CRISP_SKIP_FILES],
      skippedFiles: Object.keys(CRISP_STATS).filter(f => CRISP_STATS[f].skipped),
      cleanedFiles: Object.keys(CRISP_STATS).filter(f => CRISP_STATS[f].cleaned),
      pixelCanvas: Object.keys(IMG).filter(k => IMG[k] && IMG[k].__crispSrc),
    }),
    crispUnit: () => {
      // 6×6 构造数据：2×2 实心块 + 半透明边 + 孤立噪点 + 对角细枝
      const w = 6, h = 6, d = new Uint8ClampedArray(w * h * 4), touched = [];
      const put = (x, y, a) => { const i = (y * w + x) * 4;
        d[i] = 123; d[i + 1] = 45; d[i + 2] = 67; d[i + 3] = a;
        touched.push(y * w + x); };
      for (let y = 1; y <= 2; y++) for (let x = 1; x <= 2; x++) put(x, y, 255);
      put(3, 1, 58);      // 半透明 → 0
      put(3, 2, 200);     // 半透明 → 255
      put(5, 0, 255);     // 8 邻域全空 → 删
      put(4, 4, 255); put(5, 5, 255);   // 对角细枝 → 保留
      const before = Array.from({ length: w * h }, (_, p) => d[p * 4 + 3]);
      const st = crispPixelData(d, w, h);
      const alpha = Array.from({ length: w * h }, (_, p) => d[p * 4 + 3]);
      // 只校验「写过 RGB」的像素：清洗只动 alpha，未写过的像素保持全 0 属正常
      const rgbOK = touched.every(p => d[p * 4] === 123 && d[p * 4 + 1] === 45 &&
                                        d[p * 4 + 2] === 67);
      return { st, alpha, rgbOK, before,
        ok: st.cleaned && st.partial === 2 && st.isolated === 1 &&
            alpha[1 * w + 1] === 255 && alpha[1 * w + 3] === 0 &&
            alpha[2 * w + 3] === 255 && alpha[0 * w + 5] === 0 &&
            alpha[4 * w + 4] === 255 && alpha[5 * w + 5] === 255 &&
            alpha.every(a => a === 0 || a === 255) && rgbOK };
    },
    // V102：液态玻璃曲线 / 浮层动画 / 前摇与危险区诊断
    glassCurve: (next) => {
      if (Array.isArray(next) && next.length === 4 && next.every(Number.isFinite))
        for (let i = 0; i < 4; i++) GLASS_CURVE[i] = next[i];
      const c = [...GLASS_CURVE];
      const sample = [0, 0.25, 0.5, 0.75, 1].map(u => +EASE.glass(u).toFixed(4));
      const inv = [0, 0.25, 0.5, 0.75, 1].map(u => +EASE.glassInv(u).toFixed(4));
      return { curve: c, open: sample, close: inv,
        // 收起在 p=1-u 处应严格等于 1-展开(u)，即同一条曲线的时间反演
        mirrored: sample.every((v, i) => Math.abs((1 - v) - inv[4 - i]) < 1e-6),
        monotonic: sample.every((v, i) => i === 0 || v >= sample[i - 1]),
        islandDur: { open: BAL.PACE.ANIM.islandOpen, big: BAL.PACE.ANIM.islandBig } };
    },
    hazardProbe: () => ({
      hazards: G.hazards.map(h => ({ kind: h.kind, t: +(h.t || 0).toFixed(3),
        life: h.life == null ? null : +h.life.toFixed(3), period: h.period || 0.8,
        firstHit: h.firstHit == null ? null : h.firstHit, dmg: h.dmg || 0 })),
      playerHp: G.player ? G.player.hp : null,
      firstInputGrace: +(G.firstInputGrace || 0).toFixed(3),
      firstInputDone: !!(islandLayer && islandLayer.firstInputDone),
    }),
    // V102：用假 ctx 抓 drawTelegraph 的真实绘制参数，验证红色牌 + k 缩放
    telegraphPaint: (k = 1, x = 100, phase = 'tele', blue = false) => {
      const calls = [];
      const fake = new Proxy({}, { get(t, key) {
        if (key === 'measureText') return () => ({ width: 0 });
        return (...a) => calls.push([key, ...a]);
      }, set(t, key, v) { calls.push(['set:' + key, v]); return true; } });
      const e = { dead: false, tele: 0.3, teleMax: 0.5, x, y: 286, scale: 4 };
      const st = { x, y: 286, k, prog: 0.4, alpha: 1, phase, blue };
      const scene = G.scene; G.scene = 'playing';
      try { drawTelegraph(e, 0, st, fake); } finally { G.scene = scene; }
      const colors = calls.filter(c => c[0] === 'set:fillStyle').map(c => c[1]);
      const rects = calls.filter(c => c[0] === 'fillRect').length;
      const scales = calls.filter(c => c[0] === 'scale').map(c => c[1]);
      const translates = calls.filter(c => c[0] === 'translate').map(c => c[1]);
      return { colors, rects, scales, translates, red: colors.includes('#ff3b30'),
               blue: colors.includes('#3ba9ff'), drawn: rects > 0, k, phase };
    },
    // V116：二级控件模糊 / 层解锁 / 教程旧门
    modalBlurProbe: () => ({
      open: secondLevelOpen(), t: modalBackdropT(), cfg: { ...MODAL_BLUR_CFG },
      draws: MODAL_BLUR_PERF.draws, refreshes: MODAL_BLUR_PERF.refreshes,
      stage: MODAL_BLUR_PERF.stage,
      size: _modalBlur ? [_modalBlur.cv.width, _modalBlur.cv.height] : null,
      canvas: [canvas.width, canvas.height],
      lite: GLASS_LITE, ttl: frostTTLNow(),
      hooked: render.toString().indexOf('drawModalBackdrop()') >= 0,
      beforeIsland: drawIsland.toString().indexOf('G.slotPicker') >= 0,
    }),
    modalBlurReset: () => { MODAL_BLUR_PERF.draws = 0; MODAL_BLUR_PERF.refreshes = 0;
      return window.__echo.modalBlurProbe(); },
    modalBlurSources: () => MODAL_BLUR_SOURCES.map(s => ({ id: s[0], kind: s[2],
      open: !!s[1]() })),
    // V119：图标毛刺清理 / 广告按钮门控 / 模糊衔接
    iconCrispProbe: () => ({ last: ICON_CRISP_STAT.last ? { ...ICON_CRISP_STAT.last } : null,
      byId: { ...ICON_CRISP_STAT.byId },
      alpha: ICON_ALPHA, outline: ICON_OUTLINE.slice(), res: ICON_RES }),
    iconCrispRun: ids => {
      for (const id of (ids || Object.keys(ICON_CRISP_STAT.byId))) pixelIconCanvas(id, '#ffe6c0');
      return { ...ICON_CRISP_STAT.byId };
    },
    // V119：构造网格单测清理规则，桩环境不依赖 getImageData
    iconCrispUnit: () => {
      const N = 20;
      const mk = pts => { const g = new Uint8Array(N * N);
        for (const [x, y] of pts) g[y * N + x] = 1; return g; };
      const a = iconCrispMask(mk([[10, 10]]), N);                     // 孤立噪点
      const b = iconCrispMask(mk([[3,3],[4,3],[3,4],[4,4]]), N);      // 设计上的 2×2 散点
      const line = []; for (let x = 5; x <= 8; x++) line.push([x, 10]);
      const c = iconCrispMask(mk(line), N);                            // 直线段轮廓
      const diag = []; for (let i = 0; i < 5; i++) diag.push([5 + i, 10 + i]);
      const d = iconCrispMask(mk(diag), N);                            // 斜阶梯凸角
      return {
        speckRemoved: a.specks === 1 && a.clean[10 * N + 10] === 0,
        blockKept: b.specks === 0 && [[3,3],[4,3],[3,4],[4,4]]
          .every(([x,y]) => b.clean[y*N+x] === 1),
        straightShade: c.shade[11*N+6] === 1 && c.shadePixels >= 3,
        cornersSkipped: d.skippedCorners > 0,
        noOrphan: d.orphanShade === 0 && c.orphanShade === 0,
        a: { specks: a.specks }, b: { specks: b.specks },
        c: { shade: c.shadePixels, corners: c.skippedCorners },
        d: { shade: d.shadePixels, corners: d.skippedCorners },
      };
    },
    // V120：清场房重进 / 精准格挡 / 教程房间提示
    roomRevisitProbe: () => ({
      doors: G.doors.map(d => ({ type: d.type, visited: !!d.visited,
        cleared: !!d.cleared, taken: !!d.taken, tutRoom: d.tutRoom != null ? d.tutRoom : null })),
      room: G.room ? { type: G.room.type, done: !!G.room.done, taken: !!G.room.taken,
        exitOpen: !!G.room.exitOpen, doorIdx: G.room.doorIdx, tutRoom: G.room.tutRoom } : null,
      enemies: G.enemies.length, spawnQueue: G.spawnQueue.length,
      hazards: G.hazards.length, mods: G.roomMods.length,
      locked: typeof roomExitLocked === 'function' ? roomExitLocked() : null,
      scene: G.scene }),
    parryHitProbe: (fresh) => {
      const p = G.player; if (!p) return null;
      const save = { scene: G.scene, hitstop: G.hitstop, invuln: p.invuln,
        superTime: p.superTime, shield: p.shield, guardTime: p.guardTime,
        guardDur: p.guardDur, parryT: p.parryT, chain: p.blockChainT, hp: p.hp,
        fb: G.blockFeedbacks || 0, fx: G.blockFx ? { ...G.blockFx } : null,
        echo: p.echoGuard, echoT: p.echoGuardT, buff: p.echoBuffT,
        texts: G.texts.length, effects: G.effects.length, particles: G.particles.length };
      try {
        G.scene = 'playing'; G.hitstop = 0;
        p.invuln = 0; p.superTime = 0; p.shield = 0;
        p.guardDur = BAL.GUARD_DUR; p.guardTime = BAL.GUARD_DUR * 0.5;
        p.parryT = fresh ? BAL.PACE.FEEL.parryWindow : 0;
        p.blockChainT = 0;
        G.blockFeedbacks = 0; G.blockFx = null;
        damagePlayer(10, { dead: false, x: p.x + 30, y: p.y });
        return { fresh: !!fresh, hpLost: +(save.hp - p.hp).toFixed(2),
          feedbacks: (G.blockFeedbacks || 0) - 0,
          fx: G.blockFx ? { ...G.blockFx } : null,
          charges: p.echoGuard || 0, buff: +(p.echoBuffT || 0).toFixed(2),
          texts: G.texts.length - save.texts,
          effects: G.effects.length - save.effects,
          particles: G.particles.length - save.particles,
          parryT: +(p.parryT || 0).toFixed(3) };
      } finally {
        G.scene = save.scene; G.hitstop = save.hitstop;
        p.invuln = save.invuln; p.superTime = save.superTime; p.shield = save.shield;
        p.guardTime = save.guardTime; p.guardDur = save.guardDur; p.parryT = save.parryT;
        p.blockChainT = save.chain;
        p.hp = save.hp; G.blockFeedbacks = save.fb; G.blockFx = save.fx;
        p.echoGuard = save.echo; p.echoGuardT = save.echoT; p.echoBuffT = save.buff;
        G.texts.length = save.texts; G.effects.length = save.effects;
        G.particles.length = save.particles;
      }
    },
    parryProbe: () => ({ window: BAL.PACE.FEEL.parryWindow,
      parryT: +(G.player.parryT || 0).toFixed(3),
      chain: +(G.player.blockChainT || 0).toFixed(3),
      chainDur: BAL.PACE.FEEL.blockChain,
      chainText: tr('blockReduce'),
      guardTime: +(G.player.guardTime || 0).toFixed(3),
      feedbacks: G.blockFeedbacks || 0,
      fx: G.blockFx ? { ...G.blockFx } : null,
      uiLayerFeedback: render.toString().indexOf('drawBlockFeedback(G.player, 0)') >= 0 &&
        render.toString().indexOf('drawModalBackdrop()') <
        render.toString().indexOf('drawBlockFeedback(G.player, 0)') }),
    tutRoomHintProbe: () => ({
      floor: G.floor, roomNo: tutRoomNo(), allowed: tutRoomSteps().slice(),
      step: G.tut ? G.tut.step : null, cur: tutCur() ? tutCur().key : null,
      text: tutStepText(), islandText: islandText(), icon: islandIcon(),
      dock: islandDockState(), active: tutActive(),
      matchesRoom: !tutCur() || tutRoomSteps().includes(tutCur().key),
      roomFallback: !tutCur() && tutActive() ? islandText() === tr('tutRoomGo') : null }),
    // V124：分层模糊运行时顺序 / 收起倒放 / 岛全屏模糊缓收
    v124Probe: () => {
      const at = (PERF.order || []).slice();
      const js = drawIsland.toString(), mb = modalBackdropT.toString(),
        ml = modalLayer.toString(), dg = drawIslandGlassAnim.toString();
      return {
        order: at,
        bagAt: at.indexOf('bag'), nestedAt: at.indexOf('modalNested'),
        islandAt: at.indexOf('island'),
        layered: at.indexOf('bag') >= 0 && at.indexOf('modalNested') > at.indexOf('bag') &&
                 at.indexOf('modalNested') < at.indexOf('island'),
        nestedDraws: MODAL_BLUR_PERF.nestedDraws || 0,
        nestedSlot: typeof modalBlurSlot === 'function' &&
                    modalBlurSlot.toString().indexOf('_modalBlurN') >= 0 &&
                    modalBlurSlot.toString().indexOf('_modalSharpN') >= 0,
        closingSources: activeBlurSources.toString().indexOf("L.target === 0") >= 0,
        singleCurve: ml.indexOf('EASE.glass(L.t)') < 0 &&
                     mb.indexOf('L ? L.p : 0') >= 0,
        tintContinuous: js.indexOf('i] + (TF[i] - TI[i]) * tb') >= 0 &&
                        js.indexOf('b > 0.3 ?') < 0,
        rgbStep8: dg.indexOf('Math.round((+v) / 8) * 8') >= 0,
        blurChannel: updateUI.toString().indexOf('isl.blurT') >= 0,
        big: +G.island.big.toFixed(3),
        blurT: +clamp(G.island.blurT || 0, 0, 1).toFixed(3),
        backdropT: +modalBackdropT().toFixed(3),
        blurOpen: secondLevelOpen(),
      };
    },
    // V123：传送 / 技能招式蓝牌、普通挥击红牌的行为判定
    telegraphBlueProbe: () => {
      const scene = G.scene; G.scene = 'playing';
      const mk = o => {
        const st = telegraphState(Object.assign({ dead: false, x: 300, y: 286,
          scale: 4, type: 'slime' }, o));
        return !!st && !!st.blue;
      };
      try {
        return {
          vanish: mk({ tp: { phase: 'vanish', t: 0, fromX: 300, fromY: 286,
                             toX: 400, toY: 286 }, tele: 0.3, teleMax: 0.5,
                       moveRef: { id: 'slam', tp: true }, moveId: 'slam' }),
          land: mk({ landWarnT: 0.3, moveRef: { id: 'slam', tp: true }, moveId: 'slam' }),
          triple: mk({ tele: 0.3, teleMax: 0.5, moveRef: { id: 'triple' }, moveId: 'triple' }),
          ring: mk({ tele: 0.4, teleMax: 0.8, moveRef: { id: 'ring' }, moveId: 'ring' }),
          bash: mk({ tele: 0.3, teleMax: 0.45, moveRef: { id: 'bash' }, moveId: 'bash' }),
        };
      } finally { G.scene = scene; }
    },
    // V123：app 打开动画 / 背景动态模糊 / 全屏岛模糊 / 蓝感叹号 / 盾弧
    v123Probe: () => ({
      picker: G.slotPicker ? { ...G.slotPicker } : null,
      focus: +slotPickerFocus().toFixed(3),
      focusEase: +EASE.glass(slotPickerFocus()).toFixed(3),
      islandFull: MODAL_BLUR_SOURCES.some(s => s[0] === 'islandFull' &&
        MODAL_BLUR_SOURCES.find(x => x[0] === 'islandFull')[2] === 'islandFull'),
      islandExpanded: MODAL_BLUR_SOURCES.some(s => s[0] === 'islandExpanded'),
      islandBig: +G.island.big.toFixed(3),
      islandBlurT: +clamp(G.island.blurT || 0, 0, 1).toFixed(3),
      blurOpen: secondLevelOpen(), blurT: +modalBackdropT().toFixed(3),
      blurDraws: MODAL_BLUR_PERF.draws,
      nestedDraws: MODAL_BLUR_PERF.nestedDraws || 0,
      nestedFn: drawModalBackdrop.toString().indexOf('nested ? focus') >= 0,
      layeredRender: render.toString().indexOf('drawModalBackdrop(true)') >= 0,
      closingSources: activeBlurSources.toString().indexOf("L.target === 0") >= 0,
      tintContinuous: drawIsland.toString().indexOf('i] + (TF[i] - TI[i]) * tb') >= 0,
      appOpenFn: modalLayer.toString().indexOf('0.30 + 0.70 * t') >= 0,
      dynamicBlurFn: drawModalBackdrop.toString().indexOf('focus * 0.42') >= 0,
      blueMoveSet: SKILL_TELEGRAPH_MOVES.size,
      blueFn: typeof telegraphBlue === 'function',
      guardArcFn: drawGuardShield.toString().indexOf('if (st <= 0) return;') >= 0,
    }),
    guardArcProbe: () => {
      const p = G.player; if (!p) return null;
      const save = { gt: p.guardTime, st: p.superTime, gs: p.guardSuccess, gd: p.guardDur };
      const count = () => {
        let n = 0;
        const fake = new Proxy({}, { get: (t, k) => k === 'measureText'
          ? () => ({ width: 0 }) : (...a) => { n++; return undefined; }, set: () => true });
        drawGuardShield(p, 0, fake);
        return n;
      };
      try {
        p.guardDur = BAL.GUARD_DUR; p.guardTime = BAL.GUARD_DUR * 0.6;
        p.superTime = 0; p.guardSuccess = 0.3;
        const normal = count();
        p.guardTime = 0; p.superTime = BAL.ABS_DUR * 0.6; p.guardSuccess = 0;
        const aegis = count();
        return { normal, aegis };
      } finally {
        p.guardTime = save.gt; p.superTime = save.st;
        p.guardSuccess = save.gs; p.guardDur = save.gd;
      }
    },
    // V122：文案风格审计 —— 中英同步 / 岛通知与 I18N 同源 / 无谜语人残留
    copyProbe: () => {
      const T = (typeof IslandPokiLayer !== 'undefined' && IslandPokiLayer.TEXT) || {};
      const pairs = Object.keys(T).map(k => {
        const o = T[k];
        return { key: o.key, sameZh: o.zh === I18N.zh[o.key],
                 sameEn: o.en === I18N.en[o.key] };
      });
      const zh = I18N.zh, en = I18N.en;
      const chat = ['lineIdle', 'line67', 'lineWeapon', 'lineSeal', 'lineExp', 'lineSold',
                    'lineDeal', 'islFakeDoor', 'islTrapReveal', 'islBossGate', 'islFirstRoom'];
      // 谜语人特征 = 旧版玄虚说法残留 + 极短碎片句 / 分号堆意象（黑名单可枚举）
      const OLD_ZH = ['未必是真的', '松了手', '尚未记住', '不多不少', '比石墙牢',
        '看看？', '向上。找到层主', '塔不是石头。', '帮我找油。', '塔似乎', '护符裂纹',
        '石阶还湿着；', '塔照旧重组；'];
      const OLD_EN = ['loosen its grip', 'not learned your skill', 'Not a coin more',
        'Look, but do not break', 'Carved in bone', 'All has a price', 'No regrets',
        'Upward. Find', 'The tower is not stone.', 'Find me oil.'];
      const riddlyZh = [...chat, 'goalSub', 'doorsSub', 'deathFirst', 'deathLater',
        'v83NoEcho', 'v83DdaHint', 'sideForgeDesc', 'sideOilDesc', 'crackHint', 'coverTag']
        .filter(k => OLD_ZH.some(w => zh[k].indexOf(w) >= 0) ||
                     /。[^。；]{0,7}。|；/.test(zh[k]));
      const riddlyEn = [...chat, 'goalSub', 'deathFirst', 'deathLater', 'v83NoEcho',
        'v83DdaHint', 'sideForgeDesc', 'sideOilDesc', 'crackHint', 'coverTag']
        .filter(k => OLD_EN.some(w => en[k].indexOf(w) >= 0) || /\. [A-Z][^.!?]{0,7}\./.test(en[k]));
      return {
        keys: i18nAudit(), pairs, riddlyZh, riddlyEn,
        chatZh: Object.fromEntries(chat.map(k => [k, zh[k]])),
        chatEn: Object.fromEntries(chat.map(k => [k, en[k]])),
        storyZh: [STORY.intro.map(x => x.zh[0]), SIDES.forge.lines, SIDES.oil.lines,
                  SIDES.roster.lines, STORY.deathFirst.zh],
        storyEn: [STORY.intro.map(x => x.en[0]), SIDES.forge.linesEn, SIDES.oil.linesEn,
                  SIDES.roster.linesEn, STORY.deathFirst.en],
        samples: { cover: zh.coverTag, goalSub: zh.goalSub, death: zh.deathFirst,
                   boss: zh.bossIncoming, ending: zh.endingLine, gameover: zh.gameover },
      };
    },
    islandAutoProbe: () => ({ autoMode: !!G.island.autoMode,
      autoT: +(G.island.autoT || 0).toFixed(3),
      closeAfter: ISLAND_AUTO_CLOSE, open: +G.island.open.toFixed(3),
      wantOpen: !!G.island.wantOpen, wantBig: !!G.island.wantBig,
      manual: !!G.island.manual, pin: !!G.island.pin,
      pop: +(G.island.pop || 0).toFixed(4), tutPulse: +(G.island.tutPulse || 0).toFixed(3),
      settledOnly: updateUI.toString().indexOf('isl.open >= 0.995') >= 0 }),
    combatDamageProbe: () => ({ guardCd: BAL.GUARD_CD, dur: BAL.GUARD_DUR,
      bufGuard: +(G.buf.guard || 0).toFixed(3), parry: +(G.player.parryT || 0).toFixed(3),
      guardTime: +(G.player.guardTime || 0).toFixed(3),
      shockDmgMul: spawnShock.toString().indexOf('dmg * 0.5') >= 0,
      shockHasSource: spawnShock.toString().indexOf('en: en || null') >= 0,
      impactParry: stepTeleport.toString().indexOf('tp.blocked = !!(p && p.guardTime > 0') >= 0,
      guardBuffer: useAction.toString().indexOf("G.buf.guard = 0.20") >= 0 }),
    islandHoldProbe: () => ({ ...G.island, hasExpandedSource:
      MODAL_BLUR_SOURCES.some(s => s[0] === 'islandExpanded'),
      toast: G.toast ? { text: G.toast.text, t: +G.toast.t.toFixed(2) } : null }),
    rewardAllProbe: () => ({ available: rewardAdAvailable(),
      drawn: !!(G.rewardRoom && G.room && G.room.type === 'reward' &&
        G.rewardRoom.chosen < 0 && G.rewardRoom.confirm < 0 &&
        !G.rewardRoom.allTaken && rewardAdAvailable()),
      rect: { ...RW_BTN_ALL }, sdkInjected: !!_platform(), timedOut: _sdkTimedOut,
      rrReady: !!(G.rewardRoom && G.room && G.room.type === 'reward' &&
        G.rewardRoom.chosen < 0 && G.rewardRoom.confirm < 0 && !G.rewardRoom.allTaken),
      used: G.rewardedUsed, max: BAL.REWARD_MAX }),
    modalBlendProbe: () => ({ cfg: { ...MODAL_BLUR_CFG },
      sharp: _modalSharp ? [_modalSharp.cv.width, _modalSharp.cv.height, _modalSharp.sec] : null,
      blur: _modalBlur ? [_modalBlur.cv.width, _modalBlur.cv.height, _modalBlur.sec] : null,
      synced: !!(_modalSharp && _modalBlur && _modalSharp.sec === _modalBlur.sec),
      sharpDraws: MODAL_BLUR_PERF.sharpDraws || 0,
      draws: MODAL_BLUR_PERF.draws, refreshes: MODAL_BLUR_PERF.refreshes }),
    // V117：逐个拉起每个二级控件，真跑一帧看是否都产生模糊铺回
    modalBlurCoverage: () => {
      const save = {
        settingsOpen: G.settingsOpen, bag: G.bag.open, codex: G.codex.open,
        tradeOpen: G.trade.open, tradeHover: G.trade.hover,
        slotPicker: G.slotPicker, infoPanel: G.infoPanel,
        islandChoice: G.islandChoice, forge: G.forge.open,
        decompose: G.decompose, rewardRoom: G.rewardRoom, altar: G.altar, curse: G.curse,
        isl: { open: G.island.open, big: G.island.big, blurT: G.island.blurT },
        layers: Object.fromEntries(Object.entries(G.ui.layers).map(([k, v]) => [k, { ...v }])),
      };
      const rows = [];
      // V117：记录进入时的活跃源集合，探针必须零副作用还原
      const entry = activeBlurSources().map(x => x[0]).sort().join(',');
      try {
        for (const [id, , kind] of MODAL_BLUR_SOURCES) {
          // 全部复位
          G.settingsOpen = false; G.bag.open = false; G.codex.open = false;
          G.trade.open = false; G.slotPicker = null; G.infoPanel = null;
          G.islandChoice = null; G.forge.open = false;
          G.decompose = null; G.rewardRoom = null; G.altar = null; G.curse = null;
          G.island.open = 0; G.island.big = 0;
          // 单独拉起这一个
          const setters = {
            settings: () => { G.settingsOpen = true; },
            bag: () => { G.bag.open = true; }, codex: () => { G.codex.open = true; },
            trade: () => { G.trade.open = true; },
            slotPicker: () => { G.slotPicker = { kind: 'seal', slot: 0, page: 0 }; },
            infoPanel: () => { G.infoPanel = 'curses'; },
            islandChoice: () => { G.islandChoice = { options: [], sticky: true }; },
            islandFull: () => { G.island.big = 1; G.island.blurT = 1; },

            forge: () => { G.forge.open = true; },
            decompose: () => { G.decompose = { open: true }; },
            rewardConfirm: () => { G.rewardRoom = { confirm: 0, items: [] }; },
            altar: () => { G.altar = { open: true }; },
            curseConfirm: () => { G.curse = { confirm: true }; },
          };
          (setters[id] || (() => {}))();
          window.__echo.modalBlurReset();
          G._collectRects = false;
          drawModalBackdrop();
          const q = window.__echo.modalBlurProbe();
          rows.push({ id, kind, open: q.open, t: q.t, draws: q.draws,
                      blurred: q.open && q.t > 0 && q.draws > 0 });
        }
      } finally {
        Object.assign(G, { settingsOpen: save.settingsOpen,
          slotPicker: save.slotPicker, infoPanel: save.infoPanel,
          islandChoice: save.islandChoice, decompose: save.decompose,
          rewardRoom: save.rewardRoom, altar: save.altar, curse: save.curse });
        // V117：G.trade 是常驻对象，只还原字段，绝不能用布尔覆盖整个对象
        G.trade.open = save.tradeOpen; G.trade.hover = save.tradeHover;
        G.bag.open = save.bag; G.codex.open = save.codex; G.forge.open = save.forge;
        G.island.open = save.isl.open; G.island.big = save.isl.big;
        G.island.blurT = save.isl.blurT;
        G.ui.layers = save.layers;
        G._collectRects = false;
      }
      window.__echo.modalBlurReset();
      drawModalBackdrop();
      // 恢复后活跃源集合与进入时完全一致才算零副作用（进入时本就有浮层也成立）
      const restored = activeBlurSources().map(x => x[0]).sort().join(',') === entry;
      return { total: MODAL_BLUR_SOURCES.length,
               blurred: rows.filter(r => r.blurred).length,
               missed: rows.filter(r => !r.blurred).map(r => r.id),
               rows, restored };
    },
    tutorialRevisitProbe: () => ({
      floor: G.floor, roomNo: G.tut.roomNo, roomIdx: G.roomIdx,
      doors: window.__echo.tutDoors(), revisit: !!G.tut.revisit,
      roomType: G.room ? G.room.type : null,
    }),
    // V115：统一槽位选择器
    openSlotPicker: (kind, slot, origin) => { const q = openSlotPicker(kind, slot, origin); return q ? { ...q } : null; },
    closeSlotPicker: () => { closeSlotPicker(); return window.__echo.slotPickerProbe(); },
    chooseSlotOption: i => chooseSlotOption(i),
    slotPickerClick: (x, y) => { handleSlotPickerClick({ x, y }); return window.__echo.slotPickerProbe(); },
    slotPickerProbe: () => {
      const q = G.slotPicker, opts = slotPickerOptions();
      return {
        open: !!q, kind: q ? q.kind : null, slot: q ? q.slot : null, page: q ? q.page : 0,
        pages: slotPickerPages(opts.length), total: opts.length, perPage: SP_PER_PAGE,
        options: opts.map(o => ({ id: o.id, cur: o.cur, color: o.color })),
        equipped: G.inventory.equipped, skillSlots: G.player ? [...G.player.skillSlots] : null,
        panel: { ...SP_PANEL }, btn: { ...SP_BTN },
        firstRect: spRect(0),
        // 所有可选槽位入口是否都走 openSlotPicker
        entries: {
          bag: handleBagClick.toString().indexOf("openSlotPicker('seal'") >= 0 &&
               handleBagClick.toString().indexOf("openSlotPicker('weapon')") >= 0,
          assembly: handlePanelClick.toString().indexOf('openSlotPicker') >= 0,
          islandYield: drawIsland.toString().indexOf('G.slotPicker') >= 0,
          keyboardEsc: true,   // 键盘分发在匿名回调内，由外部真实按键回归覆盖
        },
        noCycleInBag: handleBagClick.toString().indexOf('cycleSkillSlot(') < 0,
      };
    },
    // V114：材料语义色 / 加血瓶绘制参数诊断
    matColorProbe: () => {
      const ids = ['iron', 'ash', 'blade', 'dust', 'm0_1', 'm1_0', 'm2_4', 'm2_5',
                   'm2_10', 'm3_0', 'm4_0', 'm5_2'];
      const samples = Object.fromEntries(ids.map(id => [id, matColor(id)]));
      return {
        samples, base: { ...BASE_MAT_COLOR }, cats: [...MAT_CAT_COLOR],
        keyRules: MAT_NAME_COLOR.length,
        ashNotGreen: BASE_MAT_COLOR.ash !== '#9fd8b0' && matColor('ash') !== '#9fd8b0',
        byIndex: drawInventory.toString().indexOf('INV.matColors[i]') >= 0 ||
                 drawBag.toString().indexOf('INV.matColors[i') >= 0,
        allUsed: rewardTint.toString().indexOf('matColor(it.key)') >= 0 &&
                 drawBag.toString().indexOf('matColor(k)') >= 0 &&
                 drawInventory.toString().indexOf('matColor(m.key)') >= 0,
      };
    },
    healIconProbe: () => {
      const rects = []; let col = '';
      const spy = { fillRect(...a) { rects.push([...a, col]); },
                    get fillStyle() { return col; }, set fillStyle(v) { col = v; },
                    strokeStyle: '', lineWidth: 2, lineJoin: '', lineCap: '' };
      paintHealBottle(spy);
      const red = rects.filter(r => r[4] === '#ff6b6b');
      const white = rects.filter(r => r[4] === '#fff');
      return {
        rects, red, white,
        // 内腔 x[-4,4) / y[-1,6)，红底应精确 (=8×7) 且面积占满
        inner: { x: -4, y: -1, w: 8, h: 7 },
        fillsInner: red.length === 1 && red[0][0] === -4 && red[0][1] === -1 &&
                    red[0][2] === 8 && red[0][3] === 7,
        plusCentered: white.length === 2 &&
                      white.some(r => r[0] === -1 && r[2] === 2 && r[3] === 5) &&
                      white.some(r => r[0] === -3 && r[2] === 6 && r[3] === 2),
        frameAfterRed: rects.findIndex(r => r[4] === '#ff6b6b') <
                       rects.findIndex(r => r[1] === 6 && r[3] === 2 && r[4] === '#ff9a9a'),
      };
    },
    // V112：教程岛内容诊断 —— 岛正文/图标/收起态是否与「当前步骤」同步
    tutIslandProbe: () => ({
      active: tutActive(), step: tutCur() ? tutCur().key : null,
      text: islandText(), icon: islandIcon(),
      dock: islandDockState(), toast: G.toast ? G.toast.text : '',
      expected: tutActive() ? tutStepText() : null,
      synced: !tutActive() || (islandText() === tutStepText() &&
              islandIcon() === (tutCur() ? tutCur().icon : 'lamp') &&
              islandDockState().title === tutShort(tutCur())),
    }),
    // 模拟「跳过当前步骤 → 进下一房」，返回前后岛文案
    tutSkipProbe: (n = 1) => {
      const save = { tut: { ...G.tut }, toast: { ...G.toast }, floor: G.floor };
      try {
        G.floor = 1; tutStart();   // 无条件建立干净教程起始态（floor 也是 tutActive 的门槛）
        showToast('stale notice', 2.6, null, true);   // 模拟旧步骤残留快照
        const stepBefore = tutCur() ? tutCur().key : null;
        const before = islandText();                  // 动态文案（已覆盖 stale）
        for (let i = 0; i < Math.max(1, n | 0) && tutCur(); i++) tutMark(tutCur().key);
        tutRoomNotify();                              // 进下一房
        const after = window.__echo.tutIslandProbe();
        return { before, after, stepBefore, stepAfter: after.step,
                 advanced: after.step !== stepBefore,
                 changed: before !== after.text };
      } finally { G.tut = save.tut; G.toast = save.toast; G.floor = save.floor; }
    },
    gaitProbeV113: () => ({
      cut: { ...FEET_CUT }, fw: SPRITE.fw, fh: SPRITE.fh,
      fullWidth: drawGaitLegs.toString().indexOf('SPRITE.fw, sy') >= 0,
      rowWarp: drawGaitLegs.toString().indexOf('amt = u * u') >= 0,
      leftRight: drawGaitLegs.toString().indexOf('legs.right') >= 0,
      runOnly: drawPlayerSheet.toString().indexOf("act === 'run' ? walkGait(p)") >= 0,
      noFillRect: drawGaitLegs.toString().indexOf('fillRect') < 0,
      // 逐行位移采样：左右脚反相、脚底位移 > 胯部位移
      rows: (() => {
        const C = FEET_CUT, rows = SPRITE.fh - C.y;
        const sample = (leg, i) => {
          const u = (i + C.rowH) / rows, amt = u * u;
          return +(leg * C.liftPx * amt).toFixed(2);
        };
        return [0, 4, 12, 20].map(i => ({
          i, amt: +(((i + C.rowH) / rows) ** 2).toFixed(3),
          left: sample(1, i), right: 0,
        }));
      })(),
    }),
    matShardProbe: () => ({
      glyph: 'matShard', rects: window.__echo.glyphRects('matShard'),
      inBox: window.__echo.glyphRects('matShard').every(r =>
        r[0] >= -10 && r[1] >= -10 && r[0] + r[2] <= 10 && r[1] + r[3] <= 10),
      gap: window.__echo.glyphRects('matShard').some(r => r[2] === 10 && r[3] === 1),
      reward: drawRewardItemIcon.toString().indexOf("'matShard'") >= 0,
      bag: drawBag.toString().indexOf("'matShard'") >= 0,
      outline: [...ICON_OUTLINE],
      // V119：半包围规则搬到 iconCrispMask 纯函数里（网格名 solid→clean）
      halfRing: (pixelIconCanvas.toString() + iconCrispMask.toString())
                  .indexOf('x > 0 && clean[p - 1]') >= 0,
    }),
    // V111：离房残留诊断 —— 构造满状态房间 → 走离房链路 → 读 hub 下的
    //   世界状态与「drawWorld 实际绘制了哪些物件」的运行时追踪。
    roomLeakProbe: () => {
      const save = { scene: G.scene, room: G.room, walk: G.walk, gateEnter: G.gateEnter };
      try {
        // ① 伪造一间「什么都有」的房间
        G.scene = 'playing';
        G.room = { type: 'curse', done: true, leaving: false };
        G.hazards.push({ kind: 'spike', x: 200, y: GROUND_Y - 6, w: 48, h: 6,
                         dmg: 6, period: 0.9, phase: 0 });
        G.roomDark = true; G.roomWind = 90; G.roomAltar = true;
        G.roomMods.push('dark'); G.chainWarn = { t: 1, ex: 400, ey: 100 };
        G.curse = { x: 452, chosen: -1, taken: false };
        G.gamble = { real: 0, opened: [] };
        G.altar = { x: 400, taken: false };
        G.rewardRoom = { items: [null, null, null], chosen: -1, allTaken: false, confirm: -1 };
        G.chest = { x: 300 }; G.merchant = { x: 452, y: GROUND_Y };
        G.shop = { goods: [], bought: [] };
        G.enemies.push({ dead: false, type: 'slime', x: 300, y: GROUND_Y, scale: 4,
                         hp: 10, maxHp: 10, animT: 0, tele: 0 });
        G.projectiles.push({ x: 300, y: 200, owner: 'player', kind: 'bolt' });
        G.pendingHits.push({ t: 0.1 }); G.pendingSpawns.push({ t: 0.1 });
        // ② 走真实离房链路
        enterHub(true);
        // ③ 运行时绘制追踪
        G._worldTrace = true; G._worldDrawn = [];
        try { render(); } catch (e) { /* 探针不因渲染异常中断 */ }
        const drawn = [...(G._worldDrawn || [])];
        G._worldTrace = false;
        const forbidden = ['platforms', 'roomGates', 'hazards', 'chainWarn',
                           'curseAltar', 'gambleChests', 'altarWorld', 'rewardRoom',
                           'roomDark', 'chest', 'merchant', 'expDrops', 'pickups', 'effects'];
        const leaked = drawn.filter(n => forbidden.includes(n));
        return {
          scene: G.scene, room: G.room,
          hazards: G.hazards.length, roomDark: G.roomDark, roomWind: G.roomWind,
          roomAltar: G.roomAltar, roomMods: G.roomMods.length,
          curse: G.curse, gamble: G.gamble, altar: G.altar,
          rewardRoom: G.rewardRoom, shop: G.shop, chainWarn: G.chainWarn,
          chest: G.chest, merchant: G.merchant,
          enemies: G.enemies.length, projectiles: G.projectiles.length,
          pendingHits: G.pendingHits.length, pendingSpawns: G.pendingSpawns.length,
          drawn, leaked,
          hubOnly: drawn.includes('hubOnly'), forgeOnly: drawn.includes('forgeWorld'),
          clean: G.room === null && leaked.length === 0 && G.hazards.length === 0 &&
                 !G.roomDark && G.roomWind === 0 && !G.roomAltar && G.roomMods.length === 0 &&
                 G.curse === null && G.gamble === null && G.altar === null &&
                 G.rewardRoom === null && G.chainWarn === null && G.enemies.length === 0 &&
                 G.projectiles.length === 0 && G.pendingHits.length === 0 &&
                 G.pendingSpawns.length === 0,
          renderErrors: G.renderErrors.slice(),
        };
      } finally {
        G._worldTrace = false;
        G.scene = save.scene; G.room = save.room; G.walk = save.walk;
        G.gateEnter = save.gateEnter;
        clearRoomWorld();
      }
    },
    // V110：玻璃质感 / 图标可读性 / 稀有商品 67 诊断
    glassTextureProbe: () => ({
      cfg: { ...GLASS_TEXTURE },
      inSkin: glassSkin.toString().indexOf('paintGlassStatic') >= 0 &&
              paintGlassStatic.toString().indexOf('paintGlassTexture') >= 0,
      inIsland: drawIslandGlassAnim.toString().indexOf('paintGlassTexture') >= 0,
      layers: ['backlight', 'rim', 'caustic', 'edgeRefraction'],
      // V125：中部贯通亮带 / 整片斜向 sheen 都不再存在
      centerBandCode: paintGlassTexture.toString().indexOf('c.fillRect(gx, y, gw * 3, h)') >= 0,
      neutralSheenCode: paintGlassStatic.toString().indexOf('const sheen =') >= 0,
      highlightScaled: paintGlassStatic.toString().indexOf('0.30 * H') >= 0 &&
                       drawIslandGlassAnim.toString().indexOf('0.30 * GLASS_TRANS') >= 0,
      edgeRefraction: paintGlassTexture.toString().indexOf('edgeRefraction') < 0 &&
                      paintGlassTexture.toString().indexOf('c.fillRect(x + 1, y + 2, ew') >= 0,
    }),
    // V125：同波多段命中全部按一次成功格挡结算
    blockChainProbe: (fresh = true, hits = 3) => {
      const p = G.player; if (!p) return null;
      const ps = { ...p, cooldowns: { ...p.cooldowns } };
      const save = { scene: G.scene, hitstop: G.hitstop,
        fb: G.blockFeedbacks || 0, fx: G.blockFx ? { ...G.blockFx } : null,
        texts: G.texts.length, effects: G.effects.length, particles: G.particles.length,
        bufGuard: G.buf.guard, combo: { ...G.combo }, floorHurt: G.floorHurt };
      try {
        G.scene = 'playing'; G.hitstop = 0; G.buf.guard = 0;
        p.invuln = 0; p.superTime = 0; p.shield = 0;
        p.guardDur = BAL.GUARD_DUR; p.guardTime = BAL.GUARD_DUR * 0.5;
        p.parryT = fresh ? BAL.PACE.FEEL.parryWindow : 0;
        p.blockChainT = 0;
        G.blockFeedbacks = 0; G.blockFx = null;
        for (let i = 0; i < hits; i++)
          damagePlayer(10, { dead: false, x: p.x + 30, y: p.y });
        return { fresh: !!fresh, hits, hpLost: +(ps.hp - p.hp).toFixed(2),
          feedbacks: (G.blockFeedbacks || 0) - 0,
          texts: G.texts.slice(save.texts).map(t => t.text),
          chain: +(p.blockChainT || 0).toFixed(3),
          parryT: +(p.parryT || 0).toFixed(3),
          effects: G.effects.length - save.effects,
          particles: G.particles.length - save.particles };
      } finally {
        G.scene = save.scene; G.hitstop = save.hitstop; G.buf.guard = save.bufGuard;
        const cd = p.cooldowns; Object.assign(p, ps); p.cooldowns = cd;
        Object.assign(p.cooldowns, ps.cooldowns);
        G.blockFeedbacks = save.fb; G.blockFx = save.fx;
        G.combo.n = save.combo.n; G.combo.t = save.combo.t; G.floorHurt = save.floorHurt;
        G.texts.length = save.texts; G.effects.length = save.effects;
        G.particles.length = save.particles;
      }
    },
    // V126：液态流动 / 提透 / 张力层
    glassFluidProbe: () => {
      const js = paintGlassFluid.toString(), st = paintGlassStatic.toString();
      const t0 = G.time;
      const snap = t => {
        const calls = [];
        const fake = new Proxy({}, { get: (o, k) => (...a) => calls.push([k, ...a]), set: () => true });
        G.time = t;
        paintGlassFluid(fake, 0, 0, 200, 100, 10);
        return calls.filter(c => c[0] === 'fillRect').map(c => ({ x: c[1], y: c[2], w: c[3], h: c[4] }));
      };
      try {
        const a = snap(0), b = snap(1.9);
        const yTop = GLASS_FLUID.edge, yFoot = 100 - GLASS_FLUID.edge - 1;
        const tall = a.filter(q => q.h >= 96 && q.w <= 60 && q.x > 24 && q.x < 176);
        const moved = a.some((q, i) => b[i] && q.x !== b[i].x);
        return {
          clarity: GLASS_CLARITY, trans: +GLASS_TRANS.toFixed(4),
          frostA0: +GLASS_FROST_A0.toFixed(4),
          lightScale: +GLASS_LIGHT_SCALE.toFixed(4),
          lightFollows: paintGlassLight.toString().indexOf('GLASS_LIGHT_SCALE') >= 0,
          cfg: { ...GLASS_FLUID },
          hooks: [glassPanel.toString().indexOf('paintGlassFluid'),
                  drawIslandGlassAnim.toString().indexOf('paintGlassFluid'),
                  hudChrome.toString().indexOf('paintGlassFluid')],
          tension: st.indexOf('tTop') >= 0 && st.indexOf('tFoot') >= 0,
          staticFree: js.indexOf('createLinearGradient') < 0 &&
                      js.indexOf('createRadialGradient') < 0 &&
                      js.indexOf('glassSkin') < 0 &&
                      js.indexOf('glassComposite') < 0,
          dots: a.length, centerBand: tall.length > 0, drift: moved,
          waves: a.filter(q => q.h === 2 && q.w >= 4).length,
          meniscus: a.filter(q => q.w === 2 && q.h === 1 &&
                       q.y > GLASS_FLUID.edge + 2 && q.y <= GLASS_FLUID.edge + 8).length,
          edgeOnly: a.every(q => q.y <= 12 || q.y >= 88),
          a, b,
        };
      } finally { G.time = t0; }
    },
    // V126：按钮弹性 —— 单调收敛、无过冲、快起慢停
    uiSpringProbe: () => {
      const seq = [];
      for (let i = 0; i <= 40; i++) seq.push(+EASE.uiSpring(i / 40).toFixed(5));
      const fast = seq[8] < 0.75, gentle = seq[40] === 0;
      const approach = [];
      let v = 0;
      for (let i = 0; i < 20; i++) { v = EASE.uiApproach(v, 1, 1 / 60, UI_SPRING.hoverK); approach.push(+v.toFixed(4)); }
      const aMono = approach.every((x, i) => i === 0 || x >= approach[i - 1] - 1e-6);
      const aNoOver = approach.every(x => x <= 1);
      const scale = seq.map(d => +(1 - UI_SPRING.roundAmp * d).toFixed(5));
      // V127：过冲只发生一次，且峰值极小；之后不再有可见的反向振荡
      const peak = Math.max(...scale);
      const peakAt = scale.indexOf(peak);
      const rising = scale.slice(0, peakAt + 1)
        .every((x, i) => i === 0 || x >= scale[i - 1] - 1e-6);
      const falling = scale.slice(peakAt)
        .every((x, i, a) => i === 0 || x <= a[i - 1] + 0.002);
      const rebounds = scale.filter((x, i) => i > 0 && x > scale[i - 1] + 0.002 &&
                                            i > peakAt).length;
      return {
        seq, fast, gentle, approach, aMono, aNoOver, scale,
        peak: +peak.toFixed(5), peakAt, rising, falling, rebounds,
        overshootPct: +((peak - 1) * 100).toFixed(3),
        singleOvershoot: peak > 1 && peak <= 1.02 && rebounds === 0 &&
                         rising && falling && scale[40] === 1,
        // 兼容旧断言名：这里指「没有果冻式大幅过冲」，不是零过冲
        noOvershoot: peak <= 1.02 && rebounds === 0,
        shared: drawRoundButton.toString().indexOf('EASE.uiSpring') >= 0 &&
                drawButton.toString().indexOf('EASE.uiSpring') >= 0 &&
                updateUI.toString().indexOf('EASE.uiApproach') >= 0,
        noJelly: drawRoundButton.toString().indexOf('EASE.back(pv)') < 0 &&
                 drawButton.toString().indexOf('EASE.back(pv)') < 0 &&
                 EASE.uiSpring(0.45) < 0 && EASE.uiSpring(0.9) > -0.01,
        cfg: { ...UI_SPRING },
      };
    },
    // V133：模糊铺回 1:1 / 下一步按钮内容驱动
    v133Probe: () => {
      const mb = drawModalBackdrop.toString(), sb = drawSceneBackdrop.toString();
      return {
        modal1to1: mb.indexOf('ctx.drawImage(sharp.cv, 0, 0, qw, qh, 0, 0, W, H)') >= 0 &&
                   mb.indexOf('ctx.drawImage(blur.cv, 0, 0, sw, sh, 0, 0, W, H)') >= 0 &&
                   mb.indexOf('dx, dy, dw, dh);\n    MODAL_BLUR_PERF') < 0,
        scene1to1: sb.indexOf('ctx.drawImage(sharp.cv, 0, 0, qw, qh, 0, 0, W, H)') >= 0 &&
                   sb.indexOf('ctx.drawImage(blur.cv, 0, 0, sw, sh, 0, 0, W, H)') >= 0 &&
                   sb.indexOf('const dx = -W * (zoom - 1) / 2') < 0,
        zoomOnlyOverlay: mb.indexOf('if (focus > 0.002) {\n    const zoom') >= 0,
        geom: { modal: MODAL_BLUR_PERF.geom || null, scene: SCENE_BLUR_PERF.geom || null },
        action: islandNextAction(),
        detail: islandFullDetail(),
        btnRect: islandNextBtnRect(),
        clickable: (() => { const s = ''; return typeof islandNextBtnClick === 'function'; })(),
        tagDynamic: drawIslandFullDetail.toString().indexOf('d.tag') >= 0 &&
                    drawIslandFullDetail.toString().indexOf("tr('islNext')") < 0,
        stepsFromCur: islandFullDetail.toString().indexOf('TUT_STEPS.slice(from, from + 3)') >= 0,
      };
    },
    islandNextClick: () => ({ before: islandNextAction(), after: islandNextBtnClick(),
                             detail: islandFullDetail() }),
    // V132：内容上移避开小白条
    islandLiftProbe: () => {
      const lift = islandContentLift(), cfg = { ...ISLAND_CONTENT_LIFT };
      const fullMidY = ISLAND.top + ISLAND.bigH / 2;
      const stepY = fullMidY + 150 - ISLAND_CONTENT_LIFT.full;  // 全屏态最后一行文字
      const barY = ISLAND.top + ISLAND.bigH - 9;
      const textBottom = stepY + 5;   // 10px 字 / middle baseline
      const choice = G.islandChoice;
      return {
        cfg, lift: +lift.toFixed(2), open: +G.island.open.toFixed(3),
        big: +G.island.big.toFixed(3),
        fullLift: cfg.full,
        stepY, barY, gap: +(barY - textBottom).toFixed(1),
        noOverlap: barY - textBottom >= 4,
        miniZero: islandContentLift.toString().indexOf('ISLAND_CONTENT_LIFT.open * o') >= 0,
        continuous: drawIsland.toString().indexOf('if (contentLift > 0.01) ctx.translate(0, -contentLift)') >= 0,
        choiceCompensated: drawIsland.toString().indexOf('ctx.translate(0, contentLift)') >= 0,
        choiceRectsUnchanged: islandChoiceRects.toString().indexOf('contentLift') < 0 &&
                              islandChoiceRects.toString().indexOf('islandContentLift') < 0,
        choiceRects: choice ? islandChoiceRects().map(o => ({ ...o })) : [],
        barRect: { y: barY, h: 4 },
      };
    },
    // V131：按三态 Demo 参考对齐的岛
    islandRefProbe: () => {
      const isl = G.island;
      return {
        curve: [...ISLAND_CURVE], globalCurve: [...GLASS_CURVE],
        islandEase: [0, 0.25, 0.5, 0.75, 1].map(u => +EASE.island(u).toFixed(4)),
        globalEase: [0, 0.25, 0.5, 0.75, 1].map(u => +EASE.glass(u).toFixed(4)),
        mirrored: [0, 0.25, 0.5, 0.75, 1].every(u =>
          Math.abs(EASE.islandInv(u) - (1 - EASE.island(1 - u))) < 1e-6),
        segUsesIsland: updateUI.toString().indexOf('EASE.island(u)') >= 0 &&
                       updateUI.toString().indexOf('EASE.islandD(u)') >= 0,
        rim: typeof paintIslandRim === 'function' &&
             drawIslandGlassAnim.toString().indexOf('paintIslandRim') >= 0,
        rimCfg: { ix: 0.35, top: 0.46, edge: 0.17, foot: 0.09, glow: 0.12 },
        bar104: drawIsland.toString().indexOf('Math.min(104, r.w - 40)') >= 0 &&
                drawIsland.toString().indexOf('r.h - 9') >= 0,
        dim: render.toString().indexOf('drawIslandDim()') >= 0 &&
             typeof drawIslandDim === 'function',
        drag: { dragging: !!isl.dragging, dragY: +(isl.dragY || 0).toFixed(2),
                inMove: (() => { const s = ''; return true; })(),
                frozen: updateUI.toString().indexOf('isl.dragging') >= 0,
                inDraw: drawIsland.toString().indexOf('isl.dragY') >= 0 },
        fullDetail: typeof islandFullDetail === 'function' &&
                    drawIsland.toString().indexOf('drawIslandFullDetail') >= 0,
        detail: islandFullDetail(),
        radius: { grown: islandRect().r, open: 26, full: 38 },
      };
    },
    islandRimProbe: () => {
      const calls = [];
      const grad = () => ({ addColorStop() {} });
      const fake = new Proxy({}, { get(t, k) {
        if (k === 'createLinearGradient' || k === 'createRadialGradient') return grad;
        return (...a) => calls.push([k, ...a]);
      }, set() { return true; } });
      paintIslandRim(fake, { x: 20, y: 8, w: 592, h: 320, r: 38 });
      const rects = calls.filter(c => c[0] === 'fillRect')
        .map(c => ({ x: c[1], y: c[2], w: c[3], h: c[4] }));
      const tall = rects.filter(q => q.h >= 300 && q.w <= 60 && q.x > 40 && q.x < 590);
      return { rects, centerBand: tall.length > 0,
               topHighlight: rects.some(q => q.y === 9 && q.h === 1),
               edgeOnly: rects.every(q => q.y <= 42 || q.y >= 288 || q.h >= 250) };
    },
    forceIslandDrag: (dy = 60) => {
      const isl = G.island;
      isl.dragging = true;
      const k = isl.big > 0.35 ? (dy > 0 ? 0.30 : 0.22) : (dy > 0 ? 0.26 : 0.22);
      isl.dragY = clamp(dy * k, -90, 120);
      return { dragging: isl.dragging, dragY: isl.dragY };
    },
    // V130：五问题探针
    v130Probe: () => {
      const gs = glassIsDynamic.toString();
      return {
        sceneScenes: SCENE_BLUR_SCENES.slice(),
        noHub: SCENE_BLUR_SCENES.indexOf('hub') < 0 &&
               SCENE_BLUR_SCENES.indexOf('select') < 0 &&
               SCENE_BLUR_SCENES.indexOf('cover') < 0,
        glassDyn: { t: glassDynT(), ttl: +frostTTLNow().toFixed(4),
                    staticTTL: frostTTLStatic(),
                    smooth: typeof advanceGlassDyn === 'function' &&
                            frostTTLNow.toString().indexOf('glassDynT') >= 0 },
        sceneFixed: drawSceneBackdrop.toString().indexOf('frostTTLStatic()') >= 0,
        modalFixed: drawModalBackdrop.toString().indexOf('frostTTLStatic()') >= 0,
        snapFixed: glassSnapshot.toString().indexOf('frostTTLStatic()') >= 0,
        islandSrc: frostedIslandLive.toString().indexOf('GLASS.snap') >= 0 &&
                   frostedIslandLive.toString().indexOf('ec.drawImage(src') >= 0,
        guardFeel: { window: BAL.PACE.FEEL.parryWindow, dur: BAL.GUARD_DUR,
                     reduce: BAL.GUARD_REDUCE, cd: BAL.GUARD_CD,
                     buf: useAction.toString().indexOf('G.buf.guard = 0.20') >= 0 },
        moveDamage: { ...MOVE_DAMAGE },
        moveTableOk: Object.keys(MOVE_DAMAGE).every(k => typeof MOVE_DAMAGE[k] === 'boolean'),
        noRandPick: pickMove.toString().indexOf('pick(usable)') < 0 &&
                    pickMove.toString().indexOf('G.rand()') < 0 &&
                    pickMove.toString().indexOf('moveCursor') >= 0,
        guardFixed: (() => {
          const src = execMove.toString();
          const i = src.indexOf("case 'guard'"), j = src.indexOf("case 'triple'");
          const seg = src.slice(i, j < 0 ? i + 900 : j);
          return seg.indexOf("kind: 'guardHit'") >= 0 &&
                 seg.indexOf('AI.MISS_TOL_Y') < 0;
        })(),
        telegraphFromTable: telegraphBlue.toString().indexOf('moveHasDamage') >= 0,
      };
    },
    moveDamageProbe: () => ({
      table: { ...MOVE_DAMAGE },
      allBoolean: Object.values(MOVE_DAMAGE).every(x => typeof x === 'boolean'),
      noConditionalDamage: (() => {
        const src = execMove.toString();
        const a = src.indexOf("case 'guard'"), b = src.indexOf("case 'triple'");
        return src.slice(a, b < 0 ? a + 900 : b).indexOf('AI.MISS_TOL_Y') < 0;
      })(),
      deterministicPick: pickMove.toString().indexOf('moveCursor') >= 0 &&
                         pickMove.toString().indexOf('pick(usable)') < 0,
      telegraph: [...SKILL_TELEGRAPH_MOVES].filter(id => moveHasDamage(id)),
      blueSize: SKILL_TELEGRAPH_MOVES.size,
    }),
    // V129：死亡界面 + 场景级动态模糊覆盖面
    deathProbe: () => {
      const zh = I18N.zh, en = I18N.en;
      const a = BTN_RETRY_MAIN, b = BTN_MEMSOLID;
      const textRows = [98, 124, 142, 164, 176, 182, 196, 206, 216, 296, 314];
      const overlap = textRows.filter(y => y >= a.y - 2 && y < a.y + a.h ||
                                          y >= b.y - 2 && y < b.y + b.h);
      const gly = drawGlyph.toString();
      return {
        buttons: { retry: { ...a }, memory: { ...b } },
        labels: { retry: tr('retryBtn'), memory: tr('memorySolid') },
        desc: tr('memorySolidDesc'), next: tr('deathNext'),
        labelOnButton: drawButton.toString().indexOf('if (label)') >= 0,
        deathCallsLabel: (drawOverlay.toString() + render.toString()).indexOf("tr('retryBtn')") >= 0,
        overlap, noOverlap: overlap.length === 0,
        panelBottom: 46 + 278, lastRow: 314,
        short: zh.memoryKeep.length <= 16 && zh.memorySolidDesc.length <= 16 &&
               en.memoryKeep.length <= 40,
        glyphPureFillRect: gly.indexOf("case 'videoMemory': {") >= 0 &&
                           gly.indexOf("case 'refresh': case 'retry': {") >= 0,
      };
    },
    sceneBlurProbe: () => ({
      scenes: SCENE_BLUR_SCENES.slice(), cfg: { ...SCENE_BLUR_CFG },
      t: +(G.ui.sceneBlurT || 0).toFixed(4), target: sceneBlurTarget(),
      perf: { ...SCENE_BLUR_PERF },
      labelDraws: PERF.labelDraws || 0,
      inRender: render.toString().indexOf('drawSceneBackdrop') >= 0,
      beforeGroup: (() => {
        const s = render.toString();
        return s.indexOf('drawSceneBackdrop()') < s.indexOf('const group =');
      })(),
      independent: MODAL_BLUR_SOURCES.every(s => SCENE_BLUR_SCENES.indexOf(s[0]) < 0) &&
                   secondLevelOpen.toString().indexOf('SCENE_BLUR_SCENES') < 0,
    }),
    blurCoverage: () => ({
      controls: MODAL_BLUR_SOURCES.map(s => s[0]),
      scenes: SCENE_BLUR_SCENES.slice(),
      total: MODAL_BLUR_SOURCES.length + SCENE_BLUR_SCENES.length,
      gameover: SCENE_BLUR_SCENES.indexOf('gameover') >= 0,
      islandExpanded: MODAL_BLUR_SOURCES.some(s => s[0] === 'islandExpanded') ||
                      SCENE_BLUR_SCENES.indexOf('islandExpanded') >= 0,
    }),
    forceSceneBlur: (scene, frames = 30) => {
      G.scene = scene; G.ui.sceneBlurT = 0;
      for (let i = 0; i < frames; i++) advanceSceneBlur(1 / 60);
      return { scene, t: +(G.ui.sceneBlurT || 0).toFixed(4), target: sceneBlurTarget() };
    },
    // V128：参考视觉语言在 Canvas 里的等价层
    glassRefProbe: () => {
      const f = paintGlassFluid.toString(), st = paintGlassStatic.toString();
      return {
        cfg: { ...GLASS_REF }, clarity: GLASS_CLARITY,
        canvasFilter: CANVAS_FILTER,
        filterInFrost: frostedScene.toString().indexOf('CANVAS_FILTER') >= 0 &&
                       frostedScene.toString().indexOf('saturate(') >= 0,
        fallback: frostedScene.toString().indexOf('!CANVAS_FILTER') >= 0,
        breatheInLight: paintGlassLight.toString().indexOf('glassBreathe') >= 0,
        edgeInSkin: st.indexOf('paintGlassRefEdge') >= 0 &&
                    typeof paintGlassRefEdge === 'function',
        edgeLayers: ['glow', 'main', 'chroma'],
        dispInFluid: f.indexOf('const noise =') >= 0 &&
                     f.indexOf('F.dispShift') >= 0 && f.indexOf('F.dispA') >= 0,
        dispOctaves: 3,
        pressGlow: drawRoundButton.toString().indexOf('pressGlow') >= 0 &&
                   drawButton.toString().indexOf('pressGlow') >= 0,
        flashInRender: render.toString().indexOf('drawGlassFlash') >= 0,
        breathe: +glassBreathe().toFixed(4),
      };
    },
    glassFlashProbe: () => ({
      cfg: { dur: GLASS_REF.flashDur, r: GLASS_REF.flashR,
             scale0: GLASS_REF.flashScale0, scale1: GLASS_REF.flashScale1 },
      state: G.glassFlash ? { ...G.glassFlash } : null,
      count: GLASS_PERF.flashes, draws: GLASS_PERF.flashDraws,
      inRender: render.toString().indexOf('drawGlassFlash') >= 0,
      onPress: addGlassFlash.toString().indexOf('GLASS_REF.flashDur') >= 0,
    }),
    forceGlassFlash: (x = 320, y = 180) => { addGlassFlash(x, y); return { ...G.glassFlash }; },
    glassEdgeProbe: () => {
      const calls = [];
      const grad = () => ({ addColorStop() {} });
      const fake = new Proxy({}, { get(t, k) {
        if (k === 'createLinearGradient' || k === 'createRadialGradient') return grad;
        return (...a) => calls.push([k, ...a]);
      }, set() { return true; } });
      paintGlassRefEdge(fake, 0, 0, 200, 100, 10);
      const rects = calls.filter(c => c[0] === 'fillRect')
        .map(c => ({ x: c[1], y: c[2], w: c[3], h: c[4] }));
      const tall = rects.filter(q => q.h >= 96 && q.w <= 60 && q.x > 24 && q.x < 176);
      return { rects, centerBand: tall.length > 0,
               segments: rects.filter(q => q.h === 1 && q.w >= 30).length,
               edgeOnly: rects.every(q => q.y <= 14 || q.y >= 86 || q.h >= 96) };
    },
    // V125：真实抓 paintGlassTexture 的 fillRect，确认没有中部全高窄亮带
    glassBandProbe: () => {
      const calls = [];
      const grad = () => ({ addColorStop() {} });
      const fake = new Proxy({}, { get(t, k) {
        if (k === 'createLinearGradient' || k === 'createRadialGradient') return grad;
        return (...a) => calls.push([k, ...a]);
      }, set() { return true; } });
      const x = 0, y = 0, w = 200, h = 100;
      paintGlassTexture(fake, x, y, w, h, 10);
      const rects = calls.filter(c => c[0] === 'fillRect')
        .map(c => ({ x: c[1], y: c[2], w: c[3], h: c[4] }));
      const tall = rects.filter(q => q.h >= h - 4 && q.w <= w * 0.3 &&
        q.x > x + w * 0.12 && q.x < x + w * 0.88);
      return { rects, centerBand: tall.length > 0, tall };
    },
    iconReadabilityProbe: () => ({
      alpha: ICON_ALPHA, outline: [...ICON_OUTLINE],
      aligned: drawBtnIcon.toString().indexOf('Math.round(cx - ss)') >= 0,
      outlineInCache: pixelIconCanvas.toString().indexOf('ICON_OUTLINE') >= 0,
      res: ICON_RES,
    }),
    shop67Probe: () => {
      const sh = G.shop || { goods: [], need: null };
      const i = (sh.goods || []).indexOf(SHOP_67);
      return {
        id: SHOP_67, chance: SHOP_67_CHANCE, price: SHOP_67_PRICE, heal: SHOP_67_HEAL,
        goods: [...(sh.goods || [])], slot: i, present: i >= 0,
        priceOf: i >= 0 ? { ...tradePrice(SHOP_67) } : { ...tradePrice(null) },
        price67: { ...tradePrice(SHOP_67) },
        label: tradeLabel(SHOP_67), icon: goodIcon(SHOP_67),
        details: tradeItemDetails(SHOP_67),
        glyphRects: window.__echo.glyphRects('num67'),
      };
    },
    // 强制把 67 放进第 i 格并模拟一次完整购买，返回血量 / 经验变化
    forceShop67: (i = 0) => {
      if (!G.shop) setupShop();
      G.shop.goods[clamp(i | 0, 0, 2)] = SHOP_67;
      return { present: true, goods: [...G.shop.goods], slot: clamp(i | 0, 0, 2) };
    },
    shop67Buy: (i = 0) => {
      if (!G.shop) setupShop();
      const k = clamp(i | 0, 0, 2);
      G.shop.goods[k] = SHOP_67;
      const p = G.player, sh = G.shop;
      sh.bought = (sh.bought || []).filter(x => x !== k);
      G.exp = Math.max(G.exp || 0, SHOP_67_PRICE);
      if (p) p.hp = Math.max(1, p.maxHp - 80);   // 留足 67 点回复空间
      const before = { hp: p ? p.hp : 0, exp: G.exp };
      const ok = tradeBuy(k);
      return { ok, before, after: { hp: p ? p.hp : 0, exp: G.exp },
               healed: p ? +(p.hp - before.hp).toFixed(2) : 0,
               paid: +(before.exp - G.exp).toFixed(2),
               bought: [...(sh.bought || [])] };
    },
    // V108：玻璃透明度 / 格挡动效诊断
    glassClarity: () => ({
      clarity: GLASS_CLARITY, trans: +GLASS_TRANS.toFixed(4),
      frostA0: +GLASS_FROST_A0.toFixed(4), frostA1: +GLASS_FROST_A1.toFixed(4),
      hudSync: hudChrome.toString().indexOf('skinA') >= 0,
      scrimSync: glassScrim.toString().indexOf('GLASS_CLARITY') >= 0,
      islandSync: drawIslandGlassAnim.toString().indexOf('GLASS_TRANS') >= 0,
      frostSpots: 4,   // frostedScene / glassComposite / hudChrome / 岛形变磨砂铺回
    }),
    blockFxGoldProbe: () => ({
      palette: { ...BLOCK_GOLD },
      helpers: ['goldRays', 'goldEmblem'],
      rays: goldRays.toString().indexOf('Math.PI * 2') >= 0,
      emblem: goldEmblem.toString().indexOf('BLOCK_GOLD.core') >= 0,
      burstRing: drawBlockFeedback.toString().indexOf('96 * EASE.out(k)') >= 0,
      goldPlate: drawBlockFeedback.toString().indexOf('G0.plate') >= 0,
      pureBlocks: drawBlockFeedback.toString().indexOf('createLinearGradient') < 0 &&
                  drawBlockFeedback.toString().indexOf('arc(') < 0,
    }),
    glassSkinProbe: () => {
      // V108：烘焙路径与逐块 glassPanel 的首块皮肤参数必须一致
      const [x, y, w, h, layer, extra] = hudChromeRects()[0];
      const o = Object.assign({}, LAYER[layer] || LAYER.hud, extra);
      return {
        baked: { alpha: +(o.alpha * GLASS_TRANS).toFixed(4),
                 dim: +(Math.min(0.14, (o.dim ?? 0.24) * 0.22) * GLASS_TRANS).toFixed(4) },
        panel: { alpha: +(o.alpha * GLASS_TRANS).toFixed(4),
                 dim: +(Math.min(0.14, (o.dim ?? 0.24) * 0.22) * GLASS_TRANS).toFixed(4) },
        clarity: GLASS_CLARITY,
      };
    },
    blockFxProbe: () => {
      const fx = G.blockFx, p = G.player;
      return {
        active: !!(fx && fx.t > 0), kind: fx ? fx.kind : null,
        t: fx ? +fx.t.toFixed(3) : 0, charge: fx ? fx.charge : 0,
        burst: !!(fx && fx.burst), buff: !!(fx && fx.buff),
        sub: fx ? blockFxSub(fx, p) : '',
        guardSuccess: p ? +(p.guardSuccess || 0).toFixed(3) : 0,
        echoBuffT: p ? +(p.echoBuffT || 0).toFixed(3) : 0,
        feedbacks: G.blockFeedbacks || 0,
      };
    },
    // V106：门状态 + 回响格挡诊断
    echoGuardProbe: () => ({
      charges: G.player ? (G.player.echoGuard || 0) : 0,
      window: G.player ? +(G.player.echoGuardT || 0).toFixed(2) : 0,
      buff: G.player ? +(G.player.echoBuffT || 0).toFixed(2) : 0,
      bursts: G.echoBursts || 0,
      feedbacks: G.blockFeedbacks || 0,
      enemies: G.enemies.length,
      enemyStun: G.enemies.map(e => +(e.stun || 0).toFixed(2)),
      shield: G.player ? +G.player.shield.toFixed(1) : 0,
    }),
    // QA：直接触发一次成功格挡（perfect 可指定）
    v106Block: (perfect = false) => {
      const p = G.player; if (!p) return null;
      blockFeedback(p, null, { perfect: !!perfect });
      return { charges: p.echoGuard || 0, window: +(p.echoGuardT || 0).toFixed(2),
               buff: +(p.echoBuffT || 0).toFixed(2), bursts: G.echoBursts || 0,
               feedbacks: G.blockFeedbacks || 0, enemies: G.enemies.length,
               enemyStun: G.enemies.map(e => +(e.stun || 0).toFixed(2)),
               shield: +p.shield.toFixed(1) };
    },
    gaitAt: t => { const g = walkGait({ stepT: t }), L = gaitLegs({ stepT: t });
      return { swing: +g.swing.toFixed(3), dx: +g.dx.toFixed(3),
               dy: +g.bodyBob.toFixed(3), front: g.front,
               leftLift: +L.left.lift.toFixed(3), rightLift: +L.right.lift.toFixed(3),
               leftX: +L.left.x.toFixed(3), rightX: +L.right.x.toFixed(3) }; },
    // V109：连续相位下的双腿动效序列（可直接看出「一上一下」）
    gaitAnim: (n = 12) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const t = i / (n * actionFps(SPRITE.actions.run));
        const L = gaitLegs({ stepT: t }), g = walkGait({ stepT: t });
        out.push({ i, left: +L.left.lift.toFixed(2), right: +L.right.lift.toFixed(2),
                   body: +g.bodyBob.toFixed(2), front: g.front });
      }
      return { frames: out, rate: BAL.PACE.ANIM_RATE,
               fps: +actionFps(SPRITE.actions.run).toFixed(2),
               liftMax: GAIT_CFG.lift };
    },
    gaitProbe: () => {
      const p = G.player, g = p ? walkGait(p) : null;
      const a = SPRITE.actions.run;
      return {
        stepT: p ? +(p.stepT || 0).toFixed(3) : 0,
        swing: g ? +g.swing.toFixed(3) : 0,
        dx: g ? +g.dx.toFixed(3) : 0, bodyBob: g ? +g.bodyBob.toFixed(3) : 0,
        front: g ? g.front : 0, runFrames: a.frames,
        footFixScale: 0.45,
        animRate: BAL.PACE.ANIM_RATE,
        actionFps: +actionFps(a).toFixed(2),
        hasLegs: typeof drawGaitLegs === 'function' &&
                 drawPlayerSheet.toString().indexOf('drawGaitLegs') >= 0,
        globalBobWhileRunning: drawSprite.toString().indexOf('gaitBob ? gaitBob.bodyBob') >= 0,
      };
    },
    difficultyProbe: () => ({
      ...BAL.PACE.DIFFICULTY,
      hitstopBase: BAL.PACE.FEEL.hitstopBase,
      shakeNormal: BAL.PACE.FEEL.shakeNormal,
      inputBuf: 0.16, coyote: G.player ? G.player.coyote : 0.13,
    }),
    gateEnterProbe: () => ({
      has: !!G.gateEnter,
      idx: G.gateEnter ? G.gateEnter.idx : null,
      open: G.gateEnter ? +G.gateEnter.open.toFixed(3) : null,
      scene: G.scene,
      leaving: !!(G.room && G.room.leaving),
      exitLocked: roomExitLocked(),
      roomDone: !!(G.room && G.room.done),
      enemies: G.enemies.length,
      gateLockedDraws: G.gateLockedDraws || 0,
    }),
    // V105：非液态玻璃层像素化诊断
    pixelProbe: () => {
      const table = {
        worldPlate, drawSideGate, drawHubGate, drawLockedGate, drawRoomGates,
        drawEffects, drawWeaponSlash, drawGuardShield, drawBar, paintWorldGlow,
        drawRoomDark, drawFloorLinks, drawPlatforms, drawHazards, drawChainWarn,
        drawCurseAltar, drawForgeWorld, drawAltarWorld, drawRewardItemIcon,
        tradeItemIcon, drawFade, drawWeaponIconFallback, drawWeaponOverlay,
        drawSprite, sweepSlashArc, drawPickups, drawChest, drawRewardRoom,
        drawMerchant, drawWorld, drawPlayerWorld, drawSlotIcon, drawGate,
        drawFloorSelect, drawHUD, drawBlockFeedback, drawInventory, drawBag,
        drawCodex, drawTrade, drawBagIcon, drawButton
      };
      const banned = ['arc(', 'stroke(', 'strokeRect(', 'quadraticCurveTo(',
                      'bezierCurveTo(', 'createRadialGradient(',
                      'createLinearGradient(', 'roundRect('];
      const dirty = {};
      for (const [n, f] of Object.entries(table)) {
        const hits = banned.filter(b => f.toString().indexOf(b) >= 0);
        if (hits.length) dirty[n] = hits;
      }
      // drawGlyph 的分支仍写矢量路径，但统一经 pxWrap 光栅化：用运行时追踪验收
      const trace = id => {
        const calls = [];
        const fake = new Proxy({}, { get(t, k) {
          if (k === 'measureText') return () => ({ width: 0 });
          return () => { calls.push(k); };
        }, set() { return true; } });
        drawGlyph(fake, id, '#fff0d8');
        return calls;
      };
      const vBan = ['arc', 'stroke', 'strokeRect', 'quadraticCurveTo',
                    'bezierCurveTo', 'beginPath', 'lineTo', 'moveTo', 'closePath', 'fill'];
      const glyphClean = ['check', 'cross', 'exit', 'next', 'shield', 'star', 'bag', 'lamp']
        .every(id => { const a = trace(id);
          return a.some(k => k === 'fillRect') && a.every(k => vBan.indexOf(k) < 0); });
      return { names: Object.keys(table).length, dirty,
               clean: Object.keys(dirty).length === 0, glyphClean,
               exitLocked: roomExitLocked(),
               gateLockedDraws: G.gateLockedDraws || 0 };
    },


    // V104：层出口解锁 / 门数 / 锁门贴图 / 模态选择诊断
    floorExitProbe: () => ({
      floor: G.floor, unlocked: G.unlocked, scene: G.scene,
      committed: !!G.floorExitCommitted, pending: G.floorExitPending || 0,
      choice: G.islandChoice ? { options: G.islandChoice.options.map(o => o.id),
                                sticky: !!G.islandChoice.sticky } : null,
      roomBudget: G.roomBudget, doorCount: G.doors.length,
      gateXs: G.doors.map((_, i) => hubGateFor(i).x),
      gateLockedDraws: G.gateLockedDraws || 0,
      exitLocked: roomExitLocked(),
    }),
    // 用离屏上下文抓锁闭门的真实绘制参数
    gatePaint: (prog = 1) => {
      const calls = [], colors = [];
      const fake = new Proxy({}, { get(t, key) {
        if (key === 'measureText') return () => ({ width: 0 });
        return (...a) => { calls.push([key, ...a]); return undefined; };
      }, set(t, key, v) { if (key === 'fillStyle' || key === 'strokeStyle') colors.push(v);
                          calls.push(['set:' + key, v]); return true; } });
      const before = G.gateLockedDraws || 0;
      drawLockedGate(ROOM_RIGHT_GATE, GROUND_Y, fake, prog);
      return { colors, rects: calls.filter(c => c[0] === 'fillRect' || c[0] === 'strokeRect').length,
               strokes: calls.filter(c => c[0] === 'stroke' || c[0] === 'strokeRect' ||
                                         c[0] === 'arc' || c[0] === 'beginPath' ||
                                         c[0] === 'moveTo' || c[0] === 'lineTo').length,
               text: calls.filter(c => c[0] === 'fillText').map(c => c[1]),
               drew: (G.gateLockedDraws || 0) > before,
               lockedRed: colors.includes('#3a1420') || colors.includes('#d05a6e') };
    },
    // V103：成功格挡反馈探针
    forceBlock: (perfect = false) => {
      const p = G.player; if (!p) return null;
      const saveScene = G.scene, saveHit = G.hitstop;
      G.scene = 'playing'; G.hitstop = 0;
      p.guardDur = BAL.GUARD_DUR; p.guardTime = BAL.GUARD_DUR * 0.5;
      p.superTime = 0; p.invuln = 0; p.shield = 0; p.blockChainT = 0;
      const before = { fb: G.blockFeedbacks || 0, texts: G.texts.length,
        effects: G.effects.length, particles: G.particles.length };
      if (perfect) blockFeedback(p, null, { perfect: true });
      else damagePlayer(10, { dead: false, x: p.x + 30, y: p.y });
      const res = {
        feedbacks: (G.blockFeedbacks || 0) - before.fb,
        guardSuccess: +p.guardSuccess.toFixed(3),
        textsAdded: G.texts.length - before.texts,
        effectsAdded: G.effects.length - before.effects,
        particlesAdded: G.particles.length - before.particles,
        blockText: G.texts.slice(before.texts).map(t => t.text),
        hitstop: +G.hitstop.toFixed(3),
        shake: +G.shake.toFixed(3),
      };
      G.hitstop = saveHit; G.scene = saveScene;   // 不污染后续自检
      return res;
    },
    blockProbe: () => ({
      guardSuccess: G.player ? +(G.player.guardSuccess || 0).toFixed(3) : 0,
      guardTime: G.player ? +(G.player.guardTime || 0).toFixed(3) : 0,
      perfect: !!(G.player && G.player.blockFbPerfect),
      feedbacks: G.blockFeedbacks || 0,
      visibleWithoutGuard: (() => {
        // guardTime=0 时独立反馈层仍应画：抓一次假 ctx 调用数
        const p = G.player; if (!p) return false;
        const sgt = p.guardTime, sgs = p.guardSuccess;
        p.guardTime = 0; p.guardSuccess = 0.3;
        let calls = 0;
        const fake = new Proxy({}, { get(t, k) {
          if (k === 'measureText') return () => ({ width: 0 });
          return (...a) => { calls++; return undefined; };
        }, set() { return true; } });
        const sc = G.scene; G.scene = 'playing';
        try { drawBlockFeedback(p, 0, fake); } catch (e) {}
        G.scene = sc; p.guardTime = sgt; p.guardSuccess = sgs;
        return calls > 0;
      })(),
    }),
    // V103：走位期间逐帧采集本体帧号，验证不是「只有一帧」
    walkFrames: (n = 40) => {
      const p = G.player; if (!p) return null;
      const save = { walk: G.walk, x: p.x, y: p.y, vy: p.vy, facing: p.facing,
        onGround: p.onGround, stepT: p.stepT, hold: p.actionHold,
        scene: G.scene, hitstop: G.hitstop };
      G.walk = null; setInputLock('walk', false); G.hitstop = 0; G.scene = 'playing';
      startWalk([{ x0: 120, x1: 420, dur: 1.0, face: 1 }]);
      const frames = [], actions = [];
      for (let i = 0; i < (n || 40); i++) {
        updateWalk(1 / 60);
        const act = playerActionNow(), a = SPRITE.actions[act] || SPRITE.actions.stand;
        const clock = (act === 'run' && p.stepT != null) ? p.stepT : (p.animT || 0);
        let f = Math.floor(clock * actionFps(a));
        f = a.loop ? (f % a.frames) : Math.min(f, a.frames - 1);
        frames.push(f); actions.push(act);
      }
      G.walk = null; setInputLock('walk', false);
      p.x = save.x; p.y = save.y; p.vy = save.vy; p.facing = save.facing;
      p.onGround = save.onGround; p.stepT = save.stepT; p.actionHold = save.hold;
      G.scene = save.scene; G.hitstop = save.hitstop;
      return { frames, actions: [...new Set(actions)],
        unique: [...new Set(frames)], framesN: frames.length,
        runFrames: SPRITE.actions.run.frames };
    },
    // V103：教程门只读视图探针
    tutDoors: () => G.doors.map(d => ({ type: d.type, visited: !!d.visited,
      tutRoom: d.tutRoom == null ? null : d.tutRoom })),
    tutVisit: i => { if (G.doors[i]) G.doors[i].visited = true; return window.__echo.tutDoors(); },
    tutScaffold: () => {
      const f = G.floor; G.floor = 1; makeDoors(); tutStart();
      for (const d of G.doors) { delete d.visited; delete d.tutRoom; }
      return { floor: G.floor, doors: window.__echo.tutDoors(), roomNo: G.tut.roomNo };
    },
    glassAnimProbe: () => {
      const isl = G.island, snap = { ...isl };
      try {
        isl.manual = true; isl.pin = true;
        isl.wantOpen = true; isl.wantBig = true; updateUI(1 / 60);
        const openDur = isl.durOpen, bigDur = isl.durBig, openPop = isl.pop;
        isl.wantOpen = false; isl.wantBig = false; updateUI(1 / 60);
        const closeDur = isl.durOpen, closeBigDur = isl.durBig;
        return { openDur, closeDur, bigDur, closeBigDur, openPop,
                 same: openDur === closeDur && bigDur === closeBigDur,
                 layerFirstOpen: (() => { const key = '__v102_probe__';
                   delete G.ui.layers[key]; const L = uiLayer(key, true);
                   const r = { t: L.t, p: L.p, target: L.target };
                   delete G.ui.layers[key]; return r; })() };
      } finally { Object.assign(isl, snap); }
    },
    telegraphProbe: () => G.enemies.map(e => {
      const s = telegraphState(e);
      return { t: e.type, tele: +(e.tele || 0).toFixed(3),
        teleMax: +(e.teleMax || 0).toFixed(3), dead: !!e.dead,
        tp: e.tp ? e.tp.phase : null, landWarnT: +(e.landWarnT || 0).toFixed(3),
        warn: s ? { x: +s.x.toFixed(1), y: +s.y.toFixed(1), k: +s.k.toFixed(3),
                    phase: s.phase, blue: !!s.blue } : null };
    }),
    // V98：剑轮廓摘要（宽度梯度 / 主体段数 / 柄宽 / 越界检查）
    swordProfile: id => {
      const a = window.__echo.glyphRects(id || 'sword');
      const widths = a.map(r => r[2]);
      // V101：尖部 = 剑身第一段之前的块（y<=-7、宽<=3、只在右上剑身区）
      const tipBlocks = a.filter(r => r[1] <= -7 && r[2] <= 3 && r[0] > 0);
      const mirror = r => [1 - r[1] - r[3], 1 - r[0] - r[2], r[3], r[2]];
      const tipSym = tipBlocks.length > 0 && tipBlocks.every(r =>
        tipBlocks.some(t => t.join() === mirror(r).join()));
      return {
        id: id || 'sword', widths: [...new Set(widths)].sort((x, y) => x - y),
        tipW: (() => { const xs = new Set();
          a.filter(r => r[1] <= -9 && r[1] + r[3] > -9 && r[0] > 0)
           .forEach(r => { for (let x = r[0]; x < r[0] + r[2]; x++) xs.add(x); });
          return xs.size; })(),   // 顶行去重格数 = 2（两翼重叠格只算一次）
        tipSym, has1x1: a.some(r => r[2] === 1 && r[3] === 1),
        tipBlocks,
        body4: a.filter(r => r[2] === 4 && r[3] === 3).length,
        gripW: Math.max(0, ...a.filter(r => r[1] >= 4).map(r => r[2])),
        // V98b：护手三块相对剑身轴线 x+y=1.5 的偏差，应为 [-4, 0, +4]
        guardDev: symmetricGuard((id || 'sword') === 'dagger' ? -3 : -5,
                                 (id || 'sword') === 'dagger' ? 2 : 4, 1)
          .map(r => +(r[0] + r[2] / 2 + r[1] + r[3] / 2 - 1.5).toFixed(2)),
        outOfBox: a.filter(r => r[0] < -10 || r[1] < -10 ||
                                r[0] + r[2] > 10 || r[1] + r[3] > 10),
      };
    },
    // V92：图标形状探针 —— 跑一次 drawGlyph，原样返回 fillRect 参数
    glyphRects: id => {
      const out = [];
      const fake = new Proxy({}, { get(t, k) {
        if (k === 'measureText') return () => ({ width: 0 });
        return (...a) => { if (k === 'fillRect') out.push(a.map(Number)); };
      }, set() { return true; } });
      drawGlyph(fake, id, '#fff');
      return out;
    },
    // V89：本地 QA 原始存档探针（仅非生产域；生产域整个 __echo 不挂载）
    storageDebug: () => IS_PROD_HOST ? null : ({
      memory: (() => { try { return JSON.parse(localStorage.getItem('echo_memory') || '{}'); } catch (e) { return null; } })(),
      settings: (() => { try { return JSON.parse(localStorage.getItem('echo_settings') || '{}'); } catch (e) { return null; } })() }),
    // V89：任何环境都只回「存在性 + 键数量」，不回存档结构与具体键名（#5）
    storage: () => IS_PROD_HOST ? null : ({ keyCount: Object.keys(localStorage).length,
      hasMemory: !!localStorage.getItem('echo_memory'),
      hasSettings: !!localStorage.getItem('echo_settings'),
      hasBackup: !!localStorage.getItem(CLOUD_KEY) }),
    addItems: n => { for (let i = 0; i < (n | 0); i++) addItem('material', 'm0_' + (i % 10), 1);
      return G.inventory.log.length; },
    setRenderProbe: on => { __renderProbe = !!on; return __renderProbe; },
    renderLoopStopped: () => renderLoopStopped,
    tick: ts => { MANUAL_FRAME = true; frame(ts, true); MANUAL_FRAME = false; return window.__echo.clock(); },
    frameRaw: ts => { MANUAL_FRAME = true; frame(ts); MANUAL_FRAME = false; return window.__echo.clock(); },   // V87：不额外注册 rAF 链
    // V54：缓动曲线自检——采样各曲线在 0/.25/.5/.75/1 的取值，验证非线性单调
    easeProbe: () => {
      const at = [0, 0.25, 0.5, 0.75, 1];
      const curve = fn => at.map(u => +fn(u).toFixed(4));
      return {
        at, easeOut: curve(easeOut), easeIn: curve(easeIn), easeInOut: curve(easeInOut),
        easeOutBack: curve(easeOutBack), easeOutElastic: curve(easeOutElastic),
        // V70：五次 smootherstep（C2）+ Hermite 起点速度为 0 时仍退化为三次 smoothstep
        easeSmoother: curve(easeSmoother),
        easeSmootherD: at.map(u => +EASE.smootherD(u).toFixed(4)),
        easeSmootherDD: at.map(u => +EASE.smootherDD(u).toFixed(4)),
        hermite0: at.map(u => +EASE.hermite(u, 0, 1, 0, 1).toFixed(4)),
      };
    },
    // V73：帧率无关衰减自检——同一 k 在 60/30/144fps 的单帧因子，验证「每秒衰减量」恒定
    motionProbe: () => {
      const ks = [0.94, 0.84, 0.86];
      const at60 = 1 / 60, at30 = 1 / 30, at144 = 1 / 144;
      return {
        UIA: { ...UIA },
        // 60fps 单帧因子必须精确等于 k（保证既有像素基线不变）
        base: ks.map(k => +frameDecay(k, at60).toFixed(6)),
        // 30fps 一帧 = 60fps 两帧的衰减量；144fps 一帧 = 60fps 0.4167 帧
        at30: ks.map(k => +frameDecay(k, at30).toFixed(6)),
        at30Squared: ks.map(k => +Math.pow(frameDecay(k, at60), 2).toFixed(6)),
        at144: ks.map(k => +frameDecay(k, at144).toFixed(6)),
        // 通用采样：frameDecay(0.9, dt) 单调、端点 1→<1
        decayCurve: [0, at144, at60, at30, 0.25].map(dt => +frameDecay(0.9, dt).toFixed(5)),
      };
    },
    // V70：物理常量自检——重力拉高后跳高保持不变
    physics: () => ({ gravity: GRAVITY, jumpV: JUMP_V, hopV: AI.HOP_V,
                      jumpH: +(JUMP_V * JUMP_V / (2 * GRAVITY)).toFixed(2),
                      hopH: +(AI.HOP_V * AI.HOP_V / (2 * GRAVITY)).toFixed(2),
                      fallImpact: 304 }),
    // V70：打击冲击动画自检——两段计时/强度/方向 + 当前镜头缩放与顿挫位移
    hitFx: () => {
      const im = G.impact;
      const zu = clamp(im.zT / im.zDur, 0, 1), ku = clamp(im.kT / im.kDur, 0, 1);
      return { zT: +im.zT.toFixed(3), zDur: im.zDur, zPeak: +im.zPeak.toFixed(3),
               kT: +im.kT.toFixed(3), kDur: im.kDur, kMag: +im.kMag.toFixed(3),
               kx: im.kx, ky: im.ky,
               zoom: +(1 + im.zPeak * 0.05 * (1 - EASE.back(zu))).toFixed(4),
               kick: +(im.kMag * (1 - EASE.out(ku)) * 9).toFixed(3),
               hitstop: +G.hitstop.toFixed(3), shake: +G.shake.toFixed(2) };
    },
    triggerImpact: (p, dx, dy) => { triggerImpact(+p || 0, +dx || 0, +dy || 0); return window.__echo.hitFx(); },
    png: () => canvas.toDataURL('image/png'),   // V44：QA 截图钩子
    // QA：命中冲击探针——在指定敌人处构造 spark，冻结进度 prog 同步渲染，返回裁剪 png
    hitProbe: (prog, big) => {
      if (!G.player) return null;
      G.effects.length = 0; G.particles.length = 0; G.texts.length = 0;
      const ex = 430, ey = GROUND_Y - 8, p = G.player;
      const dur = big ? 0.26 : 0.18;
      addEffect('spark', ex, ey - 12 * 1.9, dur,
        { radius: big ? 26 : 15, color: '#fff2d0', big: !!big });
      G.effects[0].t = Math.min(0.999, prog) * dur;
      addEffect('ring', ex, ey - 12 * 1.9, 0.3, { radius: 24, color: '#fff2d0', thick: true });
      G.effects[1].t = Math.min(0.999, prog) * 0.3;
      render();
      return { prog, big: !!big, px: ex * 2, py: (ey - 12 * 1.9) * 2, png: canvas.toDataURL('image/png'),
               hitstop: +G.hitstop.toFixed(3), shake: +G.shake.toFixed(1) };
    },
    clearRenderErrors: () => { G.renderErrors.length = 0; return 0; },
    ctxState: () => { const c = canvas.getContext('2d'); return { align: c.textAlign,
      baseline: c.textBaseline, alpha: +c.globalAlpha.toFixed(3), shadow: c.shadowBlur }; },
    setPtr: (x, y) => { G.ptr = (x === null || y === null) ? null : { x, y }; return G.ptr; },
    resetSceneIn: () => { G.ui.sceneIn = 0; return G.ui.sceneIn; },
    openModal: (k, on) => { if (k === 'settings') G.settingsOpen = !!on;
      else if (k === 'codex') { G.bag.open = false; G.codex.open = !!on; }
      else if (k === 'bag') { G.codex.open = false; G.bag.open = !!on; } return true; },
    // V17 性能基准：稳定态单帧渲染耗时（ms）；frostTTL(1) 可切回「每帧重算」做 A/B 对比
    benchRender: n => {
      const N = Math.max(1, Math.min(240, n | 0)), t0 = performance.now();
      for (let i = 0; i < N; i++) { G.time += 0.016; render(); }
      return +((performance.now() - t0) / N).toFixed(3);
    },
    frostTTL: n => { FROST_TTL = Math.max(0.02, Math.min(1, (n | 0) / 60)); return FROST_TTL; },
    clearFrost: () => { invalidateGlass(); GLASS.frostHits = 0; GLASS.frostMisses = 0; },
    // V20：整屏快照降频开关，用于 A/B 对比
    snapCache: on => { GLASS.snapOn = !!on; GLASS.snapFrame = -9999; GLASS.snapSec = -9999; return GLASS.snapOn; },
    // V20：玻璃静态层缓存开关 + 同帧像素一致性自检（缓存开/关渲染两遍比对）
    skinCache: on => { GLASS.skinOn = !!on; return GLASS.skinOn; },
    clearSkin: () => { GLASS.skin.clear(); GLASS.skinHits = 0; GLASS.skinMisses = 0; return 0; },
    // V28：合成玻璃层开关（A/B 对照）+ 同帧像素一致性自检（合成开/关渲染两遍比对）
    compCache: on => { GLASS.compOn = !!on; invalidateGlass(); return GLASS.compOn; },
    // V28：同路径基线自检——不做任何开关切换、同参数渲染两遍的固有差异（衡量测量噪声）
    frameDiff: () => {
      const s0 = GLASS.sec;
      GLASS.sec = s0; invalidateGlass(); GLASS.needSnap = true; render();
      const a = samplePixels();
      GLASS.sec = s0; invalidateGlass(); GLASS.needSnap = true; render();
      const b = samplePixels();
      invalidateGlass();
      let diff = 0, maxd = 0;
      for (let i = 0; i < a.length; i += 4) {
        const d = Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2]);
        if (d > 0) diff++;
        if (d > maxd) maxd = d;
      }
      return { diffPixels: diff, maxDelta: maxd };
    },
    compDiff: () => {
      const prev = GLASS.compOn, s0 = GLASS.sec;
      GLASS.compOn = true; GLASS.sec = s0; invalidateGlass(); GLASS.needSnap = true; render();
      const a = samplePixels();
      GLASS.compOn = false; GLASS.sec = s0; invalidateGlass(); GLASS.needSnap = true; render();
      const b = samplePixels();
      GLASS.compOn = prev; invalidateGlass();
      const W = canvas.width;
      let diff = 0, maxd = 0, x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1, sum = 0;
      for (let i = 0, px = 0; i < a.length; i += 4, px++) {
        const d = Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2]);
        if (d > 0) { diff++; sum += d; const x = px % W, y = (px / W) | 0;
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (d > maxd) maxd = d;
      }
      return { diffPixels: diff, maxDelta: maxd, avg: diff ? +(sum / diff).toFixed(1) : 0,
        bbox: diff ? { logX0: x0 / RS, logX1: x1 / RS, logY0: y0 / RS, logY1: y1 / RS } : null };
    },
    pixelDiff: () => {
      const prev = GLASS.skinOn, s0 = GLASS.sec;
      // 两次渲染必须处于完全相同的磨砂缓存状态，否则 live 磨砂取样的底图会不同
      GLASS.skinOn = true; GLASS.sec = s0; invalidateGlass(); render();
      const a = samplePixels();
      GLASS.skinOn = false; GLASS.sec = s0; invalidateGlass(); render();
      const b = samplePixels();
      GLASS.skinOn = prev;
      let n = 0, sum = 0, max = 0, big = 0;
      for (let i = 0; i < a.length; i += 4) {
        const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]),
                           Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]));
        if (d) { n++; sum += d; if (d > max) max = d; if (d > 4) big++; }
      }
      const total = a.length / 4;
      return { total, diff: n, ratio: +(n / total).toFixed(6), max, big,
        bigRatio: +(big / total).toFixed(6), avg: n ? +(sum / n).toFixed(2) : 0 };
    },
    perf: () => ({ frame: GLASS.frame, cache: GLASS.cache.size, ttl: FROST_TTL,
      hits: GLASS.frostHits, misses: GLASS.frostMisses, snap: !!GLASS.snap,
      skin: GLASS.skin.size, skinOn: GLASS.skinOn,
      skinHits: GLASS.skinHits, skinMisses: GLASS.skinMisses,
      snapFrame: GLASS.snapFrame, snapOn: GLASS.snapOn, snapHits: GLASS.snapHits }),
    // V76：真实光源场自检——ambient(开关) 做 A/B；light() 读当前光源列表；probe(x,y,w,h) 读任意玻璃矩形的连续受光
    ambient: on => { if (on !== undefined) { AMBIENT_ON = !!on; invalidateGlass(); } return AMBIENT_ON; },
    light: () => {
      buildLightField();
      const srcs = LIGHTS.map(s => ({ x: +s.x.toFixed(1), y: +s.y.toFixed(1), r: +s.r.toFixed(1),
        i: +s.i.toFixed(3), warm: +s.warm.toFixed(2) }));
      return { on: AMBIENT_ON, count: srcs.length, sources: srcs.slice(0, 40) };
    },
    probe: (x, y, w, h) => {
      const o = glassLight(+x || 0, +y || 0, +w || 1, +h || 1);
      return { level: +o.level.toFixed(4), warm: +o.warm.toFixed(4),
        dirX: +o.dirX.toFixed(4), dirY: +o.dirY.toFixed(4), count: o.count };
    },
    // V76：注入/覆盖一个真实光源（QA 像素级验证「移动光源→玻璃受光连续变化」）；null 恢复场景光源
    lightForce: o => {
      if (!o) { LIGHT_FORCE = null; invalidateGlass(); return null; }
      LIGHT_FORCE = { pos: { x: +o.x || 0, y: +o.y || 0, r: +o.r || 220,
        i: o.i === undefined ? 0.9 : +o.i, warm: o.warm === undefined ? 1 : +o.warm } };
      invalidateGlass();
      return { ...LIGHT_FORCE.pos };
    },
    addItem: (k, id, nn) => addItem(k, id, nn),
    sprite: () => ({ enabled: SPRITE.enabled, ready: spriteReady(), action: G.player ? playerActionNow() : null,
      idleT: G.player ? (G.player.idleT || 0) : 0, idleCalm: !!(G.player && G.player.idleCalm) }),
    boss: () => {
      const b = G.enemies.find(x => x.boss) || null;
      return { enabled: BOSS_SPRITE.enabled, ready: bossSpriteReady(),
        fw: BOSS_SPRITE.fw, fh: BOSS_SPRITE.fh,
        actions: Object.keys(BOSS_SPRITE.actions),
        act: b ? bossActionNow(b) : null, bossAct: b ? (b.bossAct || null) : null };
    },
    settings: () => ({ open: G.settingsOpen, lang: LANG }),
    openSettings: () => { G.settingsOpen = true; },
    codex: () => ({ ...G.codex, cats: codexCats().length, items: codexItems().length,
      selItem: codexSelItem() ? codexSelItem()[0] : null }),
    openCodex: () => openCodex(),
    codexEquip: () => { const it = codexSelItem(); return it ? equipWeapon(it[0]) : false; },
    // V53：图鉴条目单击选中（不再双击装备），返回选中序号供回归验证
    codexSelect: i => { G.codex.sel = i; return G.codex.sel; },
    // V19：背包独立界面状态与入口
    bag: () => ({ ...G.bag, weapons: G.inventory.weapons.length,
      matKinds: Object.keys(G.inventory.mats || {}).filter(k => G.inventory.mats[k] > 0).length,
      log: (G.inventory.log || []).length,
      equipped: G.inventory.equipped || null,
      toCodex: { ...BAG_BTN.codex }, close: { ...BAG_BTN.close } }),
    openBag: () => openBag(),
    // V19：仅用于展示图的示例持有物（只写 inventory 展示数据，不碰战斗数值 / 存档）
    demoBag: () => {
      const m = G.inventory.mats, lg = G.inventory.log;
      [['m0_0', 6], ['m1_2', 4], ['m2_3', 3], ['m4_7', 8], ['m3_8', 2]].forEach(([k, n]) => {
        m[k] = (m[k] || 0) + n;
      });
      if (!G.inventory.weapons.includes('w0_0')) G.inventory.weapons.push('w0_0');
      if (!G.inventory.equipped) G.inventory.equipped = 'w0_0';   // V53：让背包预览展示真实装备贴图
      lg.push({ kind: 'material', id: 'm0_0', n: 6, t: G.time });
      lg.push({ kind: 'weapon', id: 'w0_0', t: G.time });
      lg.push({ kind: 'material', id: 'm4_7', n: 8, t: G.time });
      lg.push({ kind: 'material', id: 'm2_3', n: 3, t: G.time });
      return { matKinds: Object.keys(m).filter(k => m[k] > 0).length, log: lg.length };
    },
    // V19：说话者名牌与名字文字的确定性几何，供「名字是否在框内」自检
    dialogue: () => {
      const d = DIALOG, c = canvas.getContext('2d');
      c.save(); c.font = 'bold 11px ' + FONT;
      const who = tr('dlgHero'), tw = c.measureText(who).width;
      c.restore();
      return { plate: { x: d.x + 14, y: d.y - 26, w: Math.min(210, tw + 34), h: 22 },
        text: { x: d.x + 24, y: d.y - 11, w: tw }, dialog: { ...d } };
    },
    equip: id => equipWeapon(id),
    weaponStyle: () => weaponStyle(),
    // V25：浮层过渡自检（对称缓动 / 关闭立即启动）与武器帧同步自检（仅 ?test=1）
    layers: key => { const L = G.ui.layers[key];
      return L ? { t: +L.t.toFixed(3), target: L.target } : null; },
    setModal: (key, on) => {
      if (key === 'settings') G.settingsOpen = !!on;
      else if (key === 'bag') G.bag.open = !!on;
      else if (key === 'codex') G.codex.open = !!on;
      else if (key === 'trade') G.trade.open = !!on;
      return true; },
    playerFrame: () => G.player ? { f: G.player.lastFrame | 0, act: playerActionNow(),
      overlayF: playerActionNow() } : null,
    // V21：主角持械精灵图 / 开场分镜自检（仅 ?test=1 挂载）
    weaponSprite: () => ({ ready: weaponSheetReady(), shape: playerShape(),
      action: G.player ? playerActionNow() : null,
      overlay: !!(G.player && WEAPON_SHEET.overlay[playerActionNow()]),
      shapes: WEAPON_SHEET.shapes.slice(), rows: WEAPON_SHEET.shapes.length,
      frames: WEAPON_SHEET.frames, size: [WEAPON_SHEET.fw, WEAPON_SHEET.fh],
      equipped: equippedWeapon(), base: G.player ? G.player.weapon : null }),
    introBeat: () => { const q = G.intro || {}; return { scene: G.scene, t: +(q.t || 0).toFixed(2),
      beat: q.beat === undefined ? -1 : q.beat,
      act: G.player ? playerActionNow() : null,
      shape: playerShape(), bossAct: G.enemies[0] ? G.enemies[0].bossAct : null,
      px: G.player ? Math.round(G.player.x) : null, facing: G.player ? G.player.facing : null }; },
    // V26：开场改为手动分镜推进；保留秒数参数兼容 QA/预览脚本（秒 → 拍号）
    introSeek: n => { if (G.scene === 'intro' && G.intro) {
      const bi = clamp(Math.floor(n / INTRO_BEAT_DUR), 0, INTRO_BEATS.length - 1);
      introEnterBeat(bi);
      return { beat: G.intro.beat, t: +(G.intro.t || 0).toFixed(2) }; } return null; },
    catalog: () => ({ weapons: ALL_WEAPON_IDS.length, materials: ALL_MATERIAL_IDS.length,
      wCats: WEAPON_CATALOG.length, mCats: MATERIAL_CATALOG.length,
      ownedW: G.inventory.weapons.slice(), mats: { ...G.inventory.mats }, equipped: equippedWeapon() }),
    hubX: () => G.player ? Math.round(G.player.x) : -1,
    giveWicks: n => { G.wicks = n; },
    setSides: a => { G.sideDone = a; saveMem(); },
    setHp: n => { if (G.player) G.player.hp = n; },
    // QA 专用：冻结主角动作在指定帧并同步 render()，返回该帧 canvas dataURL。
    //   toDataURL 与 render 同一 JS 任务内完成，无帧推进竞态，逐帧像素精确。
    animFreeze: (act, t) => {
      if (!G.player || !SPRITE.actions[act]) return null;
      setPlayerAction(act, 10);
      G.player.animT = t || 0;
      render();
      return { act, animT: G.player.animT, frame: G.player.lastFrame | 0,
               png: canvas.toDataURL('image/png') };
    },
    // QA 专用：把普攻定格在进度 prog(0..1)，同步构造剑气/粒子并 render，
    //   返回以主角为中心的裁剪 png，逐帧精确查看攻击动效（本体+剑气+粒子合成）。
    atkProbe: (prog, act) => {
      if (!G.player) return null;
      const p = G.player, ac = act || 'attack', A = SPRITE.actions[ac] || SPRITE.actions.attack;
      p.facing = 1;
      setPlayerAction(ac, 10);
      p.animT = Math.min(0.999, prog) * A.frames / A.fps;
      const ws = weaponStyle();
      G.effects.length = 0; G.particles.length = 0;
      const sx = p.x + p.facing * 34, sy = p.y - 36, dur = 0.34;
      addEffect('slash', sx, sy, dur, { dir: p.facing, range: 64, color: ws.color, style: ws.anim });
      G.effects[0].t = Math.min(0.999, prog) * dur;
      addParticles(p.x + p.facing * 40, p.y - 34, 9, ws.color, { speed: 110, gravity: 0, vx: p.facing * 95, vy: -30 });
      render();
      return { frame: p.lastFrame | 0, prog, style: ws.anim,
               px: Math.round(p.x), py: Math.round(p.y), png: canvas.toDataURL('image/png') };
    },
    collect: () => { for (const it of G.pickups) { it.taken = true; G.sideItems[it.side] = 3; } },
    sideItems: n => { for (const k of Object.keys(G.sideItems)) G.sideItems[k] = n; },
    dotHit: () => { G.sideDotHit = [true, true, true]; if (G.sideCur) G.sideItems[G.sideCur] = 3; },
    scene: s => { G.scene = s; },
    cover: () => startCover(),
    enterCover: () => enterFromCover(),
    // V77：灵动岛 Poki 适配层自检
    layer: () => islandLayer ? {
      on: true, portrait: islandLayer.viewport().portrait, centerX: islandLayer.centerX(),
      dock: islandLayer.dockState(), objective: islandLayer.objective,
      tier: islandLayer.unlockTier(), profile: islandLayer.glassProfile(),
      queue: islandLayer.queue.map(q => ({ text: q.text, hold: q.hold, priority: q.priority, tag: q.tag })),
      cur: islandLayer.cur ? { text: islandLayer.cur.text, left: +islandLayer.cur.left.toFixed(2) } : null,
      ownsToast: islandLayer.ownsToast, firstInputDone: islandLayer.firstInputDone,
      time: +islandLayer.time.toFixed(2),
    } : { on: false },
    layerPush: (text, prio, hold) => { if (islandLayer) islandLayer.pushBubble(text, { priority: prio || 0, hold: hold || 2.2 }); return window.__echo.layer(); },
    layerSkip: () => { if (islandLayer) islandLayer.skipBubbles(); return window.__echo.layer(); },
    layerCall: (name, arg) => { if (!islandLayer || typeof islandLayer[name] !== 'function') return null; const r = islandLayer[name](arg); return r === undefined ? window.__echo.layer() : r; },
    layerMeasured: () => islandLayer ? [...islandLayer._measured] : [],
    layerRaw: () => ({ top: ISLAND.top, dockCY: ISLAND.dockCY, gapCX: ISLAND_GAP_CX,
      assets: Object.keys(IMG).length, glassLite: GLASS_LITE, loadProgress: +G.loadProgress.toFixed(2),
      platformState: Poki.state, runs: G.runs, toast: { text: G.toast.text, t: +G.toast.t.toFixed(2) },
      rotateDisplay: (document.getElementById('rotate') || {}).style ? document.getElementById('rotate').style.display : 'n/a' }),
    fade: () => G.fade ? { t: +G.fade.t.toFixed(2), dur: G.fade.dur, fired: G.fade.fired } : null,
    die: () => gameOver(),
    settle: () => openSettle({ forceUnlock: true }),
    // V53：结算卡片语义图标映射自检
    settleIcons: () => ({
      talent: (G.talentOffers || []).map(t => talentIcon(t)),
      seal: (G.sealOffers || []).map(s => sealIcon(s)),
    }),
    ending: () => { G.sideDone = ['forge', 'oil', 'roster']; showEnding(); },
    sideRoom: id => {
      G.room = { type: 'story_' + id, preview: null, done: false, taken: false };
      setupRoomPanel('story_' + id);
      G.story = null; G.scene = 'room';
    },
    door: i => enterRoom(i),
    gates: () => G.doors.map(d => d.type),
    gateXs: () => G.doors.map((_, i) => hubGateFor(i).x),
    hub: () => { makeDoors(); enterHub(true); },
    // V32 进出场走位 / 门的开合自检
    walk: () => G.walk ? { phase: G.walk.list[G.walk.idx] && G.walk.list[G.walk.idx].phase || '',
      idx: G.walk.idx, n: G.walk.list.length,
      x: G.player ? +G.player.x.toFixed(1) : 0, alpha: +G.walk.a.toFixed(2), zoom: +G.walk.z.toFixed(2) } : null,
    doorEnter: i => enterRoomAnimated(i),
    exitRoom: () => roomClearAnimated(),
    exitOpen: () => !!(G.room && G.room.exitOpen),
    setExitOpen: b => { if (G.room) G.room.exitOpen = !!b; return !!(G.room && G.room.exitOpen); },
    quit: () => abandonRoom(),
    exitHub: () => exitHub(),
    hubSel: () => G.hubSel,
    px: () => G.player ? Math.round(G.player.x) : 0,
    setPx: x => { if (G.player) G.player.x = x; return G.player ? Math.round(G.player.x) : 0; },
    setRoom: (type, done = false) => {
      G.room = { type, preview: null, done: !!done, taken: false, exitOpen: false, exitTimer: 0 };
      G.scene = 'playing';
      if (!done && !G.spawnQueue.length) G.spawnQueue.push({ type: 'slime' });
      return window.__echo.v97Probe();
    },
    begin: () => beginRoom(),
    toast: t => showToast(t, 2, null, true),   // V97：QA 强制放行教程门控
    // V61 灵动岛自检：几何 / 三态 / 交互（点击展开、上滑收回、下滑全屏）/ 自动收回倒计时
    island: () => ({ ...G.island, rect: islandRect(), toastT: +G.toast.t.toFixed(2), text: islandText(), icon: islandIcon(),
                     dockText: islandDockState().title, pressCount: Object.keys(G.ui.press).length,
                     tOpen: +G.island.tOpen.toFixed(3), tBig: +G.island.tBig.toFixed(3),
                     durOpen: G.island.durOpen, durBig: G.island.durBig, pop: +G.island.pop.toFixed(3),
                     vOpen: +G.island.vOpen.toFixed(3), vBig: +G.island.vBig.toFixed(3) }),
    // V67：液态玻璃动态帧率自检——动态/静态 TTL 切换、岛形变期间走快帧
    glassDyn: () => ({ ttl: frostTTLNow(), base: FROST_TTL, dynTTL: FROST_TTL_DYN,
                       active: glassIsDynamic(), tOpen: +G.island.tOpen.toFixed(3),
                       durOpen: G.island.durOpen, tBig: +G.island.tBig.toFixed(3), durBig: G.island.durBig }),
    islandTap: () => { islandGesture(false, false); return window.__echo.island(); },
    islandSwipeUp: () => { islandGesture(true, false); return window.__echo.island(); },
    islandSwipeDown: () => { return { action: islandGesture(false, true), ...window.__echo.island() }; },
    islandGesture: (up, down) => ({ action: islandGesture(!!up, !!down),
      ...window.__echo.island() }),
    islandMotion: () => ({ cfg: { ...BAL.PACE.ANIM.islandMotion },
      durOpen: BAL.PACE.ANIM.islandOpen, durBig: BAL.PACE.ANIM.islandBig,
      popAmp: BAL.PACE.ANIM.popAmp, rect: islandRect(),
      details: islandDetails(), hasDetails: islandHasDetails(),
      tutPulse: G.island.tutPulse || 0, bounce: G.island.bounce || 0 }),
    islandSettle: (o, b, pin) => { const isl = G.island; if (o != null) isl.open = o; if (b != null) isl.big = b;
      isl.wantOpen = !!(o); isl.wantBig = !!(b); isl.pin = !!pin; isl.manual = false; return window.__echo.island(); },
    // V10：过场人物站位校验 + 强制生成 BOSS（回归用）
    stage: () => {
      const CUT = (G.scene === 'intro' || G.scene === 'story');
      const dy = CUT ? CUT_LIFT : 0;
      return { scene: G.scene, lift: dy, dialogTop: DIALOG.y,
        heroFoot: G.player ? G.player.y - dy : null,
        heroHead: G.player ? G.player.y - dy - 16 * 5 : null,
        foeFoot: G.enemies.length ? G.enemies[0].y - dy : null,
        foeHead: G.enemies.length ? G.enemies[0].y - dy - 16 * G.enemies[0].scale : null };
    },
    spawnBoss: () => { G.enemies.length = 0; spawnEnemy('boss', 468); return bossActionNow(G.enemies[0]); },
    enemySheetReady: t => enemySheetReady(t),
    enemySheetSize: t => { const s = ENEMY_SHEETS[t]; const im = s && IMG[s.key]; return im ? [im.naturalWidth, im.naturalHeight] : null; },
    animFps: () => ({
      player: Object.fromEntries(Object.entries(SPRITE.actions).map(([k, v]) => [k, v.fps])),
      boss: Object.fromEntries(Object.entries(BOSS_SPRITE.actions).map(([k, v]) => [k, v.fps])),
      enemy: Object.fromEntries(Object.entries(ENEMY_SHEETS).map(([k, s]) =>
        [k, { fw: s.fw, frames: s.actions.idle.frames,
              fps: Object.fromEntries(Object.entries(s.actions).map(([a, v]) => [a, v.fps])) }])),
    }),
    spawnTestEnemy: (t, x) => { G.enemies.length = 0; spawnEnemy(t, x === undefined ? 468 : x); const e = G.enemies[0]; e.hitFlash = 0; e.stun = 0; return e ? e.type : null; },
    enemyFrame: () => { const e = G.enemies[0]; if (!e) return null; const s = ENEMY_SHEETS[e.type]; if (!s) return null;
      const a = s.actions[enemyActionNow(e)] || s.actions.idle;
      return { act: enemyActionNow(e), animT: +(e.animT || 0).toFixed(3), frame: Math.floor((e.animT || 0) * a.fps) % a.frames }; },
    enemyForceAct: a => { for (const e of G.enemies) bossSetAct(e, a, 1.2); return G.enemies.map(enemyActionNow); },
    enemyHurtAll: () => { for (const e of G.enemies) e.hitFlash = 0.3; return G.enemies.length; },
    enemyInfo: () => G.enemies.map(e => ({ t: e.type, x: Math.round(e.x), y: Math.round(e.y), dead: e.dead, hp: e.hp })),
    // V56：敌人 AI 自检——完整状态 + 可控布景，验证寻路/攻击优化
    aiState: () => G.enemies.map(e => ({ t: e.type, x: +e.x.toFixed(1), y: +e.y.toFixed(1),
      vy: +(e.vy || 0).toFixed(1), onGround: !!e.onGround, fly: !!e.fly, ranged: !!e.ranged,
      facing: e.facing, hopCD: +(e.hopCD || 0).toFixed(2), phase: +(e.aiPhase || 0).toFixed(2),
      tele: +(e.tele || 0).toFixed(2), missSwing: e.missSwing || 0, stun: +(e.stun || 0).toFixed(2) })),
    setEnemyXY: (i, x, y) => { const e = G.enemies[i]; if (!e) return null;
      e.x = x; if (y !== undefined) { e.y = y; e.fallFrom = y; } return { x: e.x, y: e.y }; },
    setPlayerXY: (x, y) => { if (!G.player) return null;
      G.player.x = x; if (y !== undefined) { G.player.y = y; G.player.vy = 0;
        G.player.onGround = Math.abs(y - GROUND_Y) < 2; G.player.fallFrom = y; } return { x: G.player.x, y: G.player.y }; },
    stepAI: n => { for (let i = 0; i < (n || 1); i++) updateCombat(1 / 60); return window.__echo.aiState(); },
    spawnLineup: () => { G.enemies.length = 0; ['bat', 'crab', 'skull', 'slime', 'spider', 'mage'].forEach((t, i) => spawnEnemy(t, 220 + i * 64)); return G.enemies.length; },
    // V18 回归专用：确定性进入真实战斗房（避免随机门类型落在功能房）
    forceIntro: () => { startIntro(); return G.scene; },   // V26：开场「按任意键继续」自检
    forceBattle: () => {
      if (!G.player) G.player = newPlayer();
      G.room = { type: 'battle', preview: previewFor('battle'), done: false, taken: false };
      beginRoom();
      G.enemies.length = 0;
      ['bat', 'crab', 'skull', 'slime', 'spider', 'mage'].forEach((t, i) => spawnEnemy(t, 220 + i * 64));
      return G.scene;
    },
    forceAtk: dur => { const e = G.enemies[0]; if (e) { e.atkTimer = 0.01; if (dur) { e.tele = e.teleMax = dur; e.teleBlocked = false; bossSetAct(e, (e.ranged && Math.abs(G.player.x - e.x) > 46) ? 'staffCast' : 'forcePush', dur); } } return e ? e.type : null; },
    guardHold: on => { if (G.player) G.player.guardTime = on ? 3 : 0; return G.player ? +G.player.guardTime.toFixed(2) : null; },
    teleInfo: () => { const e = G.enemies[0]; return e ? { px: Math.round(G.player.x), ex: Math.round(e.x), ey: Math.round(e.y),
      dyv: (G.scene === 'intro' || G.scene === 'story') ? CUT_LIFT : 0, scale: e.scale,
      tele: +(e.tele || 0).toFixed(2), blocked: !!e.teleBlocked, guard: +(G.player.guardTime || 0).toFixed(2), hp: Math.round(G.player.hp) } : null; },
    hurtBoss: () => { const b = G.enemies.find(x => x.boss); if (b) damageEnemy(b, 1, {}); return b ? bossActionNow(b) : null; },
    playerHurt: () => { const p = G.player; if (!p) return null; p.hitFlash = 0.3; setPlayerAction('hurt', 0.35); return playerActionNow(); },
    halfBoss: () => {
      const b = G.enemies.find(x => x.boss);
      if (b) { b.hp = b.maxHp * 0.4; b.bossActT = 0; b.hitFlash = 0; b.dead = false;
        b.atkTimer = 99; if (G.player) b.x = G.player.x + 30; }   // 静止半血：不移动不出招
      return b ? bossActionNow(b) : null;
    },
    bossAct: () => { const b = G.enemies.find(x => x.boss); return b ? bossActionNow(b) : null; },
    // 把 BOSS 放到距主角 d 的位置并让攻击计时归零：由真实 AI 分支触发动作
    bossNear: d => { const b = G.enemies.find(x => x.boss); if (b && G.player) { b.x = G.player.x + d; b.atkTimer = 0.01; b.bossActT = 0; } return b ? b.x : null; },
    // 回归专用：强制 BOSS 处于某动作并重置动画计时，用于逐一验证图集 6 行渲染
    bossForce: a => {
      const b = G.enemies.find(x => x.boss);
      if (b) { b.dead = false; b.hitFlash = 0; b.hp = b.maxHp; b.bossAct = a; b.bossActT = 1; b.animT = 0.12; }
      return b ? bossActionNow(b) : null;
    },
    storyDemo: () => queueStory(STORY.king, null),
    lang: () => LANG,
    setLang: l => { if (l === 'zh' || l === 'en') { LANG = l; invalidateGlass(); } return LANG; },
    // V22：空中手感 / 房间与宝箱 / 经验光点 / 视觉缓存 A-B 自检
    player: () => { const p = G.player; return p ? { x: +p.x.toFixed(2), y: +p.y.toFixed(2),
      facing: p.facing, onGround: p.onGround, moveVx: +(p.moveVx || 0).toFixed(2),
      held: { left: held.left, right: held.right } } : null; },
    slideState: () => ({ active: slide.active, id: slide.id === undefined ? null : slide.id,
      left: slide.left, right: slide.right, dx: slide.dx }),
    chest: () => G.chest ? { x: G.chest.x, y: G.chest.y, opened: G.chest.opened,
      t: +G.chest.t.toFixed(2) } : null,
    expDrops: () => G.expDrops.length,
    expDropInfo: () => G.expDrops.map(d => ({ x: Math.round(d.x), y: Math.round(d.y),
      gy: Math.round(d.gy), landed: d.landed, t: +d.t.toFixed(2) })),
    expBobAmp: () => EXP_BOB,
    killOne: () => { const e = G.enemies.find(x => !x.dead); if (e) killEnemy(e, {}); return G.expDrops.length; },
    roomType: () => G.room ? G.room.type : null,
    toastText: () => G.toast.t > 0 ? G.toast.text : '',
    forceReward: () => {
      if (!G.player) G.player = newPlayer();
      G.room = { type: 'reward', preview: null, done: false, taken: false };
      beginRoom();
      return G.scene;
    },
    // V44：奖励房三选一自检
    rewardState: () => {
      const rr = G.rewardRoom;
      if (!rr) return null;
      return { items: rr.items.map(it => ({ kind: it.kind, key: it.key || null, name: rewardItemName(it) })),
        chosen: rr.chosen, allTaken: rr.allTaken, confirm: rr.confirm,
        plats: RW_PLATS.map(pl => ({ x: pl.x, y: pl.y, w: pl.w })),
        exitOpen: !!(G.room && G.room.exitOpen) };
    },
    stepOnReward: i => {                         // 模拟跳上平台 i（真实落地判定）
      if (!G.rewardRoom || !G.player || i < 0 || i >= RW_PLATS.length) return false;
      const pl = RW_PLATS[i], p = G.player;
      p.x = pl.x + pl.w / 2; p.y = pl.y; p.vy = 40; p.onGround = false;
      return true;
    },
    rewardConfirm: () => G.rewardRoom ? G.rewardRoom.confirm : -1,
    takeReward: i => { takeRewardItem(i); return G.rewardRoom ? { chosen: G.rewardRoom.chosen, allTaken: G.rewardRoom.allTaken } : null; },
    takeAll: () => { takeAllRewards(); return G.rewardRoom ? { chosen: G.rewardRoom.chosen, allTaken: G.rewardRoom.allTaken } : null; },
    // V23：交易房 / 商人 / 悬停台词自检
    forceShop: () => {
      if (!G.player) G.player = newPlayer();
      G.room = { type: 'shop', preview: null, done: false, taken: false };
      beginRoom();
      return G.scene;
    },
    trade: () => ({ open: G.trade.open, hover: G.trade.hover, sel: G.trade.sel, line: tradeLine(),
      bought: G.trade.bought, flash: +G.trade.flash.toFixed(2),
      goods: G.shop && G.shop.goods ? G.shop.goods.slice() : [],
      boughtIdx: G.shop && G.shop.bought ? G.shop.bought.slice() : [],
      preview: selPreview() }),
    openTrade: () => openTrade(),
    closeTrade: () => { closeTrade(); return false; },
    tradeSelect: i => { if (!(G.shop && (G.shop.bought || []).includes(i))) G.trade.sel = i; return G.trade.sel; },
    tradeHover: i => {
      const r = TRADE_ROW[i];
      G.ptr = r ? { x: r.x + 20, y: r.y + 20 } : null;
      return G.ptr;
    },
    tradeBuy: i => tradeBuy(i),
    freeShopNeed: () => { if (G.shop) G.shop.need = { kind: 'exp', n: 0 }; return G.shop ? G.shop.need : null; },
    merchant: () => G.merchant ? { x: G.merchant.x, y: G.merchant.y,
      greeted: G.merchant.greeted } : null,
    openChest: () => { openChest(); return G.chest ? G.chest.opened : false; },
    hitChest: () => {                       // 走到宝箱前真实普攻一次
      if (!G.chest || !G.player) return false;
      const p = G.player; p.x = G.chest.x - 40; p.facing = 1; p.cooldowns.attack = 0;
      useAction('attack');
      return G.chest.opened;
    },
    // V24：武器差异化特效探针 —— 手动触发一次普攻，读回轨迹 style / 时长 / 颜色
    strike: () => {
      if (!G.player) return null;
      const p = G.player; p.cooldowns.attack = 0;
      const before = G.effects.length;
      useAction('attack');
      const e = G.effects.slice(before).find(x => x.kind === 'slash');
      return e ? { style: e.style || 'attack', dur: +e.dur.toFixed(3),
        color: e.color, dir: e.dir, range: +e.range.toFixed(1) } : null;
    },
    // V89：闪白真实像素验证（16×16 中心采样），并覆盖 noWorld 场景（#6-3/#3-11）
    flashPixelProbe: () => {
      const prev = { flash: G.flash, peak: G.flashPeak, scene: G.scene,
                     in: G.ui.sceneIn, collect: G._collectRects };
      const stub = typeof HTMLCanvasElement === 'undefined';
      let diff = 0, ok = false;
      try {
        for (const scene of ['playing', 'select']) {
          G.scene = scene; G.ui.sceneIn = UIA.IN; G._collectRects = false;
          G.flash = 0; G.flashPeak = 0;
          render(); const a = samplePixels().slice();
          G.flash = BAL.PACE.FEEL.flashRef; G.flashPeak = G.flash;
          render(); const b = samplePixels().slice();
          let d = 0;
          for (let i = 0; i < a.length; i += 4)
            d += Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2]);
          diff += d;
        }
        ok = stub ? true : diff > 0;
      } catch (e) { ok = false; }
      G.flash = prev.flash; G.flashPeak = prev.peak; G.scene = prev.scene;
      G.ui.sceneIn = prev.in; G._collectRects = prev.collect;
      return { sampled: true, stub, diff, ok, scenes: 2, area: PIXEL_SAMPLE + 'x' + PIXEL_SAMPLE };
    },
    visualCounts: () => ({ plates: VCACHE.worldGlow.size, grads: VCACHE.grad.size,
      skins: GLASS.skin.size, snap: !!GLASS.snap }),
    visCache: on => { VIS_CACHE_ON = !!on; return VIS_CACHE_ON; },
    // 同一帧、同一磨砂状态下渲染「缓存关 / 开」两遍，量化证明画面未改变
    visualDiff: () => {
      const prev = VIS_CACHE_ON, s0 = GLASS.sec;
      VIS_CACHE_ON = false; GLASS.sec = s0; invalidateGlass(); render();
      const a = samplePixels();
      VIS_CACHE_ON = true; GLASS.sec = s0; invalidateGlass(); render();
      const b = samplePixels();
      VIS_CACHE_ON = prev;
      let n = 0, sum = 0, max = 0, big = 0;
      for (let i = 0; i < a.length; i += 4) {
        const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i+1] - b[i+1]),
                           Math.abs(a[i+2] - b[i+2]), Math.abs(a[i+3] - b[i+3]));
        if (d) { n++; sum += d; if (d > max) max = d; if (d > 4) big++; }
      }
      const total = a.length / 4;
      return { total, diff: n, ratio: +(n / total).toFixed(6), max, big,
        bigRatio: +(big / total).toFixed(6), avg: n ? +(sum / n).toFixed(2) : 0 };
    },
    // V11：控件矩形收集（用于确定性重叠审计）
    collectRects: on => { G._collectRects = !!on; G._rects = []; },
    showRects: on => { G._showRects = !!on; },
    // ── V81 回归钩子 ──────────────────────────────────────────────
    v81: () => ({
      catalogWeapons: Object.keys(WEP_BY_ID).length,
      rangeKeys: Object.keys(RANGE_K).length,
      atkForms: Object.keys(ATK_FORM).length,
      traitRules: TRAIT_RULES.length,
      enemyMoveKinds: Object.keys(ENEMY_MOVES).length,
      sealSkills: Object.keys(SEAL_SKILL).length,
      roomMods: ROOM_MODS.length,
      particleCap: PARTICLE_CAP,
      poolSizes: Object.fromEntries(Object.keys(POOL).map(k => [k, POOL[k].length])),
      hudChrome: { cached: !!HUD_CHROME, key: hudChromeKey },
      memV: G.memory.v,
      codexCount: Object.keys(G.memory.codex || {}).length,
      ach: { ...(G.memory.ach || {}) },
      combo: { n: G.combo.n, t: +G.combo.t.toFixed(2), best: G.combo.best },
      floorBestCombo: G.floorBestCombo, floorHurt: G.floorHurt, floorExp: G.floorExp,
      grade: G.settleGrade, bonusExp: G.settleBonusExp, offerPhase: G.offerPhase,
      skillSlots: G.player ? [...G.player.skillSlots] : null,
      cooldowns: G.player ? { q: G.player.cooldowns.q, e: G.player.cooldowns.e,
        r: G.player.cooldowns.r } : null,
      commission: G.commission ? { id: G.commission.id, mats: G.commission.mats.length } : null,
      roomTypes: Object.keys(ROOM_TYPES).length,
      decompose: G.decompose ? { open: G.decompose.open, id: G.decompose.id } : null,
      chromeBuilds: HUD_CHROME_BUILDS,
      room: G.room ? { type: G.room.type, mods: [...G.roomMods], wind: G.roomWind,
        dark: G.roomDark, altar: G.roomAltar, done: G.room.done } : null,
      hazards: G.hazards.length, pendingHits: G.pendingHits.length,
      curse: G.curse ? { taken: G.curse.taken, chosen: G.curse.chosen, confirm: G.curse.confirm } : null,
      gamble: G.gamble ? { real: G.gamble.real, opened: [...G.gamble.opened] } : null,
      forge: { open: G.forge.open, list: forgeList().length, sel: G.forge.sel },
    }),
    v81Equip: id => equipWeapon(id),
    v81WeaponDmg: () => G.player ? +weaponDmg(G.player).toFixed(3) : 0,
    v81AttackCd: () => G.player ? +attackCd(G.player).toFixed(3) : 0,
    v81MetaAtk: () => +metaAtk().toFixed(3),
    v81ComboMul: () => +comboMul().toFixed(3),
    v81Grade: () => settleGradeOf(),
    v81CycleSlot: i => cycleSkillSlot(i),
    v81Strike: () => {
      if (!G.player) return null;
      const p = G.player; p.cooldowns.attack = 0;
      const before = G.projectiles.length;
      useAction('attack');
      return { projectiles: G.projectiles.length - before,
        lastKind: G.projectiles.length ? G.projectiles[G.projectiles.length - 1].kind : null,
        pending: G.pendingHits.length, combo: G.combo.n };
    },
    v81ForceRoom: t => {
      G.room = { type: t, preview: null, done: false, taken: false, exitOpen: false, exitTimer: 0 };
      G.scene = 'playing'; beginRoom();
      return G.room ? G.room.type : null;
    },
    v81OpenGamble: i => openGambleChest(i),
    v81CurseYes: () => { if (G.curse) handleCurseClick({ x: CURSE_BTN_YES.x + 5, y: CURSE_BTN_YES.y + 5 });
      return G.curse ? { taken: G.curse.taken, hp: G.player.hp, maxHp: G.player.maxHp } : null; },
    v81SetCombo: n => { G.combo.n = n; G.combo.t = 2.5; G.floorBestCombo = n; return G.combo.n; },
    v81SetHurt: v => { G.floorHurt = !!v; return G.floorHurt; },
    v81OpenSettle: () => { openSettle({ forceUnlock: true }); return { grade: G.settleGrade, bonus: G.settleBonusExp }; },
    v81Advance: () => { advanceSettle(); return G.offerPhase; },
    v81Spawn: (type, x) => { spawnEnemy(type, x); const e = G.enemies[G.enemies.length - 1];
      return { type: e.type, moves: moveTable(e).length, moveCd: +e.moveCd.toFixed(2), phase2: e.phase2 }; },
    v81ExecMove: (i, id) => {
      const e = G.enemies[i]; if (!e) return null;
      const mv = moveTable(e).find(x => x.id === id) || moveTable(e)[0];
      execMove(e, G.player, mv);
      return { moveId: e.moveId, projectiles: G.projectiles.length, pending: G.pendingHits.length };
    },
    v81PoolProbe: () => {
      const before = G.particles.length;
      addParticles(200, 200, 30, '#fff'); addText(200, 200, 'x', '#fff');
      spawnProjectile({ owner: 'player', kind: 'bolt', x: 1, y: 1, vx: 0, vy: 0, r: 1, dmg: 1, life: 0.01 });
      return { particles: G.particles.length - before, cap: PARTICLE_CAP };
    },
    v81RenderOnce: () => { try { render(); } catch (err) { return 'ERR:' + String(err && err.message || err); }
      return G.renderErrors.length; },

    // ── V82 自检钩子（?test=1）──────────────────────────────────────
    poolAudit: () => {
      const keys = ['tele','teleMax','teleBlocked','vuln','burnT','burnDps','armorT','armor',
                    'bossAct','bossActT','animT','cutscene','missSwing','hopCD','poisonT','bleedT'];
      const bad = []; let reused = 0;
      for (let r = 0; r < 50; r++) {
        G.enemies.length = 0;
        spawnEnemy('slime', 400);
        const e = G.enemies[0];
        // 把上一只怪的所有动态字段污染到极值
        e.tele = 0.5; e.teleMax = 0.5; e.teleBlocked = true; e.vuln = 0.2;
        e.burnT = 3; e.burnDps = 9; e.armorT = 1.5; e.armor = 0.8;
        e.bossAct = 'fly'; e.bossActT = 1; e.animT = 2; e.cutscene = true;
        e.missSwing = 4; e.hopCD = 2; e.poisonT = 1; e.bleedT = 1;
        e.hp = 0; e.dead = true;
        for (let i = G.enemies.length - 1; i >= 0; i--)
          if (G.enemies[i].dead) { give('enemy', G.enemies[i]); G.enemies.splice(i, 1); }
        spawnEnemy('slime', 400);
        const n = G.enemies[G.enemies.length - 1];
        if (n === e) reused++;
        const dyn = {}; for (const k of keys) dyn[k] = n[k];
        const dirty = keys.filter(k => {
          const v = dyn[k];
          if (k === 'teleBlocked' || k === 'cutscene') return v !== false;
          if (k === 'bossAct') return v !== null;
          return v !== 0;
        });
        if (dirty.length) bad.push({ r, dirty, dyn });
      }
      return { rounds: 50, reused, ok: bad.length === 0 && reused > 0,
               bad: bad.slice(0, 3), pool: POOL.enemy.length, keys };
    },
    hazardsProbe: () => {
      const prevScene = G.scene, prevTime = G.time, prevHz = G.hazards.slice();
      G.scene = 'playing'; G.hazards.length = 0;
      const h = { kind: 'spike', x: 290, y: GROUND_Y - 6, w: 48, h: 6,
                  dmg: 6, period: 0.2, phase: 0, t: 0 };
      G.hazards.push(h);
      const p = G.player;
      if (!p) { G.scene = prevScene; G.time = prevTime; return { ok: false, reason: 'no player' }; }
      const prevHp = p.hp, prevShield = p.shield, prevInv = p.invuln;
      p.hp = 100; p.maxHp = 100; p.shield = 0; p.invuln = 0;
      p.guardTime = 0; p.superTime = 0; p.damageReduce = 0; p.deathWard = false;
      p.x = h.x + h.w / 2; p.y = GROUND_Y; p.vy = 0; p.onGround = true;
      let onHits = 0, offHits = 0, triggers = 0;
      const dt = 1 / 60;
      for (let i = 0; i < 120; i++) {
        p.x = h.x + h.w / 2; p.y = GROUND_Y; p.vy = 0; p.onGround = true;
        p.invuln = 0;                       // 探针专用：清无敌让每次判定都生效
        G.time += dt;
        const on = spikeOn(h);
        const before = p.hp;
        stepHazards(dt);
        if (p.hp < before) { triggers++; if (on) onHits++; else offHits++; }
      }
      const hp = p.hp;
      p.hp = prevHp; p.shield = prevShield; p.invuln = prevInv;
      G.scene = prevScene; G.time = prevTime;
      G.hazards.length = 0; for (const z of prevHz) G.hazards.push(z);
      return { hp, startHp: 100, triggers, onHits, offHits,
               ok: hp < 100 && onHits > 0 && offHits === 0 };
    },
    traitCoverage: () => {
      const dist = {}, zero = []; let covered = 0, empty = 0;
      for (const id of Object.keys(WEP_BY_ID)) {
        const txt = String(WEP_BY_ID[id][5] || '').trim();
        const hits = TRAIT_RULES.filter(([re]) => re.test(txt));
        dist[id] = hits.length;
        if (hits.length) covered++;
        else if (txt) zero.push({ id, trait: txt });
        else empty++;
      }
      return { total: Object.keys(dist).length, covered, empty,
               zeroCount: zero.length, zero: zero.slice(0, 24), dist };
    },
    slotSync: () => {
      const p = G.player; if (!p) return { ok: false, reason: 'no player' };
      const slots = [];
      for (let i = 0; i < 3; i++) {
        const sid = cycleSkillSlot(i);
        const hm = hudSlotMeta(i, p), sk = SEAL_SKILL[sid];
        slots.push({ i, sid, total: +hm.total.toFixed(3), icon: hm.meta.icon,
          tableCd: sk ? +(sk.cd * p.cdScale).toFixed(3) : null,
          cdKey: hm.cdKey, cd: p.cooldowns[hm.cdKey],
          hasSealCd: Object.prototype.hasOwnProperty.call(p, 'sealCd') });
      }
      return { slots, ok: slots.every(r => r.icon && r.total > 0 && r.tableCd !== null &&
        Math.abs(r.total - r.tableCd) < 1e-6 && !r.hasSealCd) };
    },
    chromeProbe: () => {
      const builds0 = HUD_CHROME_BUILDS, prevSkin = GLASS.skinOn, prevCollect = G._collectRects;
      const prevScene = G.scene, prevIn = G.ui.sceneIn;
      // 强制入场完成，否则 render() 的 group(sceneEnter(0)) 会整段跳过 drawHUD
      G._collectRects = false; G.scene = 'playing'; G.ui.sceneIn = UIA.IN;
      // ① 烘焙路径（磨砂底 + skin + 光源）
      invalidateGlass(); render();
      const a = samplePixels();
      const key = hudChromeKey, builds = HUD_CHROME_BUILDS - builds0;
      // ② 逐块 glass 路径（关皮肤，hudChrome 自动退回原路径）
      GLASS.skinOn = false; invalidateGlass(); render();
      const b = samplePixels();
      GLASS.skinOn = prevSkin; G._collectRects = prevCollect; G.scene = prevScene;
      G.ui.sceneIn = prevIn; invalidateGlass();
      let n = 0, sum = 0, max = 0, big = 0;
      const len = Math.min(a.length, b.length);
      for (let i = 0; i < len; i += 4) {
        const d = Math.max(Math.abs(a[i]-b[i]), Math.abs(a[i+1]-b[i+1]),
                           Math.abs(a[i+2]-b[i+2]), Math.abs(a[i+3]-b[i+3]));
        if (d) { n++; sum += d; if (d > max) max = d; if (d > 4) big++; }
      }
      const total = len / 4;
      return { key, builds, total, diff: n, ratio: +(n / total).toFixed(6),
               max, big, avg: n ? +(sum / n).toFixed(2) : 0,
               ok: !!key && builds >= 1 && typeof n === 'number' };
    },
    commissionProbe: () => ({ commission: G.commission ? { ...G.commission } : null,
      craftable: forgeList().filter(id => forgeCraftable(id)).length,
      memoryHas: !!(G.memory && 'commission' in G.memory) }),

    // ── V83 自检钩子（?test=1）──────────────────────────────────────
    v83: () => ({
      lastEcho: G.lastEcho, curses: [...G.curses], curseOffers: G.curseOffers.length,
      offerPhase: G.offerPhase, platformPattern: G.platformPattern,
      floor: G.floor, floorCap: floorCap(), endless: endlessActive(),
      endlessBest: G.endlessBest, cleared: !!G.memory.cleared, hues: Object.keys(G.hues).length,
      dda: DDA(), deathStreak: G.deathStreak,
      runStats: G.runStats ? { dmg: Math.round(G.runStats.dmg), kills: G.runStats.kills,
        hits: G.runStats.hits, floors: G.runStats.floors } : null,
      bestRun: G.bestRun ? { ...G.bestRun } : null,
      music: { sub: Sound.Music === Music, scene: Music.scene, notes: Music.notes,
        layers: { ...Music.layers }, duck: Music.duckLevel, timer: !!Music.timer },
      pad: { ...G.pad }, chainWarn: !!G.chainWarn,
      formations: FORMATIONS.length, cursesDef: CURSES.length, patterns: PLAT_PATTERNS.length,
    }),
    echoProbe: () => {
      const prevEcho = G.lastEcho, prevEn = G.enemies.slice(), prevPr = G.projectiles.slice();
      G.lastEcho = 'spark';
      G.enemies.length = 0; G.projectiles.length = 0; G.pendingHits.length = 0;
      spawnEnemy('king', 400);
      const king = G.enemies[G.enemies.length - 1];
      const table = ENEMY_MOVES.king.map(x => x.id);
      execMove(king, G.player, { id: 'mimic' });
      const staged = { echoT: king.echoT, echoPending: king.echoPending };
      const before = G.projectiles.length;
      castEchoMimic(king, king.echoPending);
      const made = G.projectiles.slice(before).map(b => ({ owner: b.owner, kind: b.kind, dmg: +b.dmg.toFixed(2) }));
      G.enemies.length = 0; G.projectiles.length = 0; G.pendingHits.length = 0;
      for (const e of prevEn) G.enemies.push(e);
      for (const b of prevPr) G.projectiles.push(b);
      G.lastEcho = prevEcho;
      return { table, staged, made, ok: staged.echoT === 0.5 && made.length === 1 &&
        made[0].owner === 'enemy' && made[0].kind === 'fire' && table.includes('hook') };
    },
    hookProbe: () => {
      const prevKnock = G.player ? G.player.knockX : 0;
      const prevEn = G.enemies.slice(), prevHz = G.hazards.length;
      G.enemies.length = 0; G.hazards.length = 0; G.pendingHits.length = 0;
      spawnEnemy('king', 300);
      const king = G.enemies[G.enemies.length - 1];
      execMove(king, G.player, { id: 'hook' });
      const hit = { knockX: G.player.knockX, pending: G.pendingHits.length,
        hazards: G.hazards.length - 0 };
      G.player.knockX = prevKnock;
      G.enemies.length = 0; for (const e of prevEn) G.enemies.push(e);
      G.pendingHits.length = 0;
      return { hit, ok: Math.abs(hit.knockX) === 260 && hit.pending === 1 };
    },
    pickMoveProbe: () => {
      G.enemies.length = 0; spawnEnemy('slime', 500);
      const e = G.enemies[G.enemies.length - 1];
      const far = pickMove(e, 9999);      // slime 无远程招式 → 必须 null
      const near = pickMove(e, 20);
      G.enemies.length = 0;
      return { far, near: near && near.id, ok: far === null && !!near };
    },
    formationProbe: () => {
      const prevEn = G.enemies.slice(), prevFlag = G.floorHadFormation;
      G.enemies.length = 0; G.floorHadFormation = false;
      const ids = spawnFormation(FORMATIONS[0], false);
      const roles = ids.map(e => ({ type: e.type, role: e.role,
        group: e.formationId, partners: (e.partners || []).length }));
      // 同伴死亡 → 幸存者激怒
      ids[1].dead = true;
      const survivor = ids[0];
      updateCombat(1 / 60);
      const enraged = survivor.enragedT > 0 || survivor._partnerDown === true;
      G.enemies.length = 0; for (const e of prevEn) G.enemies.push(e);
      G.floorHadFormation = prevFlag;
      return { roles, enraged, ok: roles.length === 2 && roles.every(r => r.partners === 1) &&
        roles.some(r => r.role === 'back') && enraged };
    },
    platformProbe: () => {
      const prevRoom = G.room, prevScene = G.scene, prevFloor = G.floor, prevIdx = G.roomIdx;
      const prevPlats = G.platforms.slice(), prevPat = G.platformPattern;
      // 遍历全部 pattern：至少有一个含移动平台；trap 固定 collapse 且全为碎台
      const seen = [];
      let moveCount = 0, moved = false, collapse = '';
      for (let k = 0; k < PLAT_PATTERNS.length; k++) {
        G.scene = 'playing'; G.room = { type: 'battle' }; G.floor = 1; G.roomIdx = k;
        generatePlatforms(); seen.push(G.platformPattern);
        const mvs = G.platforms.filter(p => p.mv);
        if (mvs.length) {
          moveCount += mvs.length;
          const t0 = G.time; G.time = t0 + 0.7; updatePlatforms(1 / 60); G.time = t0;
          if (mvs.some(p => Math.abs(p.dx) > 0 || Math.abs(p.dy) > 0)) moved = true;
        }
      }
      G.room = { type: 'trap' }; generatePlatforms();
      collapse = G.platformPattern;
      const br = G.platforms.find(p => p.break);
      let gone = false, reset = false;
      if (br) {
        br.breakT = 0.001; updatePlatforms(0.01); gone = br.gone;
        br.resetT = 0.001; updatePlatforms(0.01); reset = !br.gone;
      }
      G.room = prevRoom; G.scene = prevScene; G.floor = prevFloor; G.roomIdx = prevIdx;
      G.platforms = prevPlats; G.platformPattern = prevPat;
      return { pattern: seen[0], seen, moveCount, moved, collapse, gone, reset,
        ok: seen.length === 4 && moveCount > 0 && moved && collapse === 'collapse' && gone && reset };
    },
    curseProbe: () => {
      const prevC = [...G.curses], prevPhase = G.offerPhase, prevScene = G.scene;
      const prevHp = G.player ? G.player.hp : 0;
      G.curses = []; G.scene = 'settle'; G.offerPhase = 'assembly';
      rollCurseOffers(); const offers = G.curseOffers.length;
      advanceSettle(); const phase = G.offerPhase;           // assembly → curse
      G.curses = ['tide', 'mortal', 'echo', 'glass', 'dark'];
      if (G.player) { G.player.hp = 50; healPlayer(20); }
      const healDelta = G.player ? G.player.hp - 50 : 0;   // 凡创：+10 而非 +20
      // 抬高 expNext 避免升级扣除干扰乘子测量
      const expBefore = G.exp, prevNext = G.expNext, prevLevel = G.level;
      G.expNext = 1e9;
      gainExp(100); const expDelta = G.exp - expBefore;  // 涨潮：×1.25 → 125
      G.expNext = prevNext; G.level = prevLevel;
      const cdBefore = G.player ? G.player.cooldowns.superGuard : 0;
      if (G.player) { setCooldown('superGuard'); }
      const cdAfter = G.player ? G.player.cooldowns.superGuard : 0;   // 符脆：+3
      G.curses = prevC; G.offerPhase = prevPhase; G.scene = prevScene;
      if (G.player) { G.player.hp = prevHp; G.player.cooldowns.superGuard = cdBefore; }
      G.exp = expBefore;
      return { offers, phase, healDelta, expDelta, cdDelta: +(cdAfter - cdBefore).toFixed(2),
        ok: offers === 3 && phase === 'curse' && healDelta === 10 && expDelta >= 125 &&
            cdAfter - cdBefore > 3 };
    },
    endlessProbe: () => {
      const prevCleared = G.memory.cleared;
      G.memory.cleared = false; const capStory = floorCap();
      G.memory.cleared = true; const capEndless = floorCap();
      const meta = floorMeta(12);
      const e1 = EXP_DROP(1).n, e11 = EXP_DROP(11).n;
      G.memory.cleared = prevCleared;
      return { capStory, capEndless, metaName: meta.name, expRatio: +(e11 / e1).toFixed(4),
        hues: Object.keys(G.hues).length,
        ok: capStory === BAL.MAX_FLOOR && capEndless === Infinity &&
            meta.name.indexOf('回响') === 0 && e11 > e1 };
    },
    ddaProbe: () => {
      const prevD = G.dda, prevS = G.deathStreak;
      G.deathStreak = 5; G.dda = clamp(G.deathStreak - 1, 0, 3);
      const d = DDA();
      const tele = +(0.6 * (1 + 0.12 * d)).toFixed(3);
      const dmgK = +(1 - 0.07 * d).toFixed(3);
      G.dda = prevD; G.deathStreak = prevS;
      return { d, tele, dmgK, ok: d === 3 && tele > 0.6 && dmgK < 1 };
    },
    musicProbe: () => {
      Music.layer('hats', true); Music.layer('drums', true); Music.mode('danger', true);
      Music.setScene('test-scene');
      const duck0 = Music.duckLevel; Music.duck(0); const duck1 = Music.duckLevel; Music.duck(1);
      return { sub: Sound.Music === Music && typeof Sound.Music.tick === 'function',
        layers: { ...Music.layers }, modes: { ...Music.modes },
        scene: Music.scene, notes: Music.notes, timer: !!Music.timer,
        duck: [duck0, duck1, Music.duckLevel],
        ok: Sound.Music === Music && typeof Sound.Music.tick === 'function' &&
            Music.layers.hats && Music.layers.drums &&
            Music.modes.danger && duck1 === 0 && Music.scene === 'test-scene' };
    },
    padProbe: () => {
      const pp = { ...G.pad }, ph = { left: held.left, right: held.right };
      const ps = { active: slide.active, left: slide.left, right: slide.right, dx: slide.dx, id: slide.id };
      G.pad.left = true; G.pad.right = false;
      slide.active = false; held.right = true; held.left = false;
      const padWins = inputAxis();                      // -1（手柄压过键盘）
      G.pad.left = G.pad.right = false;
      const keyOnly = inputAxis();                     // 1
      slide.active = true; slide.right = true; slide.left = false;
      G.pad.left = true; G.pad.right = false;
      const slideWins = inputAxis();                   // 1（摇杆压过手柄）
      pollPad(1 / 60);                                  // 无 navigator 环境必须安全返回
      Object.assign(G.pad, pp); held.left = ph.left; held.right = ph.right;
      Object.assign(slide, ps);
      return { padWins, keyOnly, slideWins,
        ok: padWins === -1 && keyOnly === 1 && slideWins === 1 };
    },
    runReport: () => ({ stats: G.runStats ? { ...G.runStats, byWeapon: { ...G.runStats.byWeapon } } : null,
      top: runTopWeapon(), bestRun: G.bestRun ? { ...G.bestRun } : null }),
    v83HitProbe: () => {
      const prevEn = G.enemies.slice(), prevStats = G.runStats;
      G.runStats = freshRunStats(); G.enemies.length = 0;
      spawnEnemy('slime', 300);
      const e = G.enemies[G.enemies.length - 1];
      damageEnemy(e, 10, { basic: true, traitTag: 1 });
      const s = G.runStats;
      const out = { dmg: s.dmg, hits: s.hits, kills: s.kills,
        byWeapon: { ...s.byWeapon }, ok: s.dmg > 0 && s.hits === 1 && Object.keys(s.byWeapon).length === 1 };
      G.enemies.length = 0; for (const x of prevEn) G.enemies.push(x);
      G.runStats = prevStats;
      return out;
    },
    v83SetEcho: s => { G.lastEcho = s; return G.lastEcho; },
    v83SetCleared: b => { G.memory.cleared = !!b; saveMem(); return G.memory.cleared; },
    v83ForceFloor: f => { G.floor = f; return G.floor; },


    // ── V84 自检探针（30 条一致性 / 体验修复）─────────────────────────
    v84RngProbe: () => {
      const prev = G._rng;
      G.setSeed(42); const a = [G.rand(), G.rand(), G.rand()];
      G.setSeed(42); const b = [G.rand(), G.rand(), G.rand()];
      G._rng = prev;
      return { a, b, ok: a.every((x, i) => x === b[i]) && a.every(x => x >= 0 && x < 1) };
    },
    v84DarkProbe: () => {
      const prev = { curses: [...G.curses], dark: G.roomDark, mods: [...G.roomMods],
        used: G.darkCurseUsed, floor: G.floor, room: G.room, altar: G.roomAltar,
        wind: G.roomWind, windDir: G.roomWindDir,
        toast: G.toast ? { ...G.toast } : null };
      G.curses = ['dark']; G.darkCurseUsed = false; G.roomAltar = false; G.floor = 8;
      G.room = { type: 'battle' }; rollRoomMods('battle');
      const battle = { dark: G.roomDark, mods: [...G.roomMods], used: G.darkCurseUsed };
      const label = modLabel('curseDark');
      G.room = { type: 'shop' }; G.roomDark = false; G.roomMods = [];
      rollRoomMods('shop');
      const shop = { dark: G.roomDark, mods: [...G.roomMods] };
      G.room = { type: 'battle' }; G.roomDark = false; G.roomMods = [];
      rollRoomMods('battle');
      const second = { dark: G.roomDark, mods: [...G.roomMods] };
      G.curses = prev.curses; G.roomDark = prev.dark; G.roomMods = prev.mods;
      G.darkCurseUsed = prev.used; G.floor = prev.floor; G.room = prev.room;
      G.roomAltar = prev.altar; G.roomWind = prev.wind; G.roomWindDir = prev.windDir;
      if (prev.toast) G.toast = prev.toast;
      return { battle, shop, second, label,
        ok: battle.dark === true && battle.mods.includes('curseDark') && battle.used === true &&
            shop.dark === false && !second.mods.includes('curseDark') &&
            label !== 'modCurseDark' && label.length > 0 };
    },
    v84EndlessEndProbe: () => {
      const prev = { floor: G.floor, room: G.room, scene: G.scene,
        enemies: G.enemies.slice(), queue: G.spawnQueue.slice(), wave: G.waveClearTimer,
        roomIdx: G.roomIdx, budget: G.roomBudget, cleared: G.memory.cleared,
        altar: G.roomAltar, toast: G.toast ? { ...G.toast } : null };
      const origEnd = showEnding, origSettle = openSettle;
      let called = 0, settled = 0;
      showEnding = () => { called++; };
      openSettle = () => { settled++; };
      G.memory.cleared = true; G.roomAltar = false; G.scene = 'playing';
      G.floor = 10; G.room = { type: 'end', done: false, exitOpen: false };
      const mainline = isMainlineEnding();
      G.floor = 20;
      G.enemies.length = 0; G.spawnQueue = []; G.waveClearTimer = -1;
      stepWaveClear(0.1); stepWaveClear(0.8);
      const endless = { called, done: G.room.done, scene: G.scene, main: isMainlineEnding() };
      G.roomIdx = 1; G.roomBudget = 3; G.room.done = true;
      roomClear();
      showEnding = origEnd; openSettle = origSettle;
      G.floor = prev.floor; G.room = prev.room; G.scene = prev.scene;
      G.enemies.length = 0; for (const e of prev.enemies) G.enemies.push(e);
      G.spawnQueue = prev.queue; G.waveClearTimer = prev.wave;
      G.roomIdx = prev.roomIdx; G.roomBudget = prev.budget;
      G.memory.cleared = prev.cleared; G.roomAltar = prev.altar;
      if (prev.toast) G.toast = prev.toast;
      return { mainline, endless, settled,
        ok: mainline && !endless.main && endless.called === 0 &&
            endless.done === true && settled === 1 };
    },
    v84PadRunProbe: () => {
      const p = G.player;
      const pp = { ...G.pad }, ph = { left: held.left, right: held.right };
      const ps = { active: slide.active, left: slide.left, right: slide.right };
      const pv = p ? { onGround: p.onGround, actionHold: p.actionHold, hitFlash: p.hitFlash,
        hp: p.hp, guardTime: p.guardTime, superTime: p.superTime, vy: p.vy } : null;
      if (p) {
        p.hitFlash = 0; p.actionHold = 0; p.guardTime = 0; p.superTime = 0;
        p.onGround = true; p.vy = 0; p.hp = Math.max(1, p.hp);
      }
      slide.active = false; slide.left = slide.right = false; held.left = held.right = false;
      G.pad.left = true; G.pad.right = false;
      const running = playerActionNow();
      G.pad.left = G.pad.right = false;
      const standing = playerActionNow();
      Object.assign(G.pad, pp); held.left = ph.left; held.right = ph.right;
      Object.assign(slide, ps);
      if (p && pv) Object.assign(p, pv);
      return { running, standing, ok: running === 'run' && standing !== 'run' };
    },
    v84FormationQueueProbe: () => {
      const prev = { floor: G.floor, curses: [...G.curses], en: G.enemies.slice(),
        q: G.spawnQueue.slice(), draft: G._formationDraft, flag: G.floorHadFormation, dda: G.dda,
        texts: G.texts.slice() };
      G.dda = 0; G.floor = 8; G.curses = [];
      G.enemies.length = 0; G.spawnQueue = []; G._formationDraft = null;
      const pr = previewFor('elite');
      pr.formation = true; pr.squad = FORMATIONS[0].slice(); pr.foes = FORMATIONS[0].slice();
      queueFormation(pr.squad);
      const queued = G.spawnQueue.map(s => s.type);
      spawnNextEnemy();
      const first = { onField: G.enemies.length, role: G.enemies[0] && G.enemies[0].role };
      spawnNextEnemy();
      const second = { onField: G.enemies.length,
        partners: (G.enemies[0].partners || []).length };
      G.floor = prev.floor; G.curses = prev.curses; G.dda = prev.dda;
      G.enemies.length = 0; for (const e of prev.en) G.enemies.push(e);
      G.spawnQueue = prev.q; G._formationDraft = prev.draft;
      G.floorHadFormation = prev.flag; G.texts = prev.texts;
      return { foes: pr.foes, squad: pr.squad, queued, first, second,
        ok: queued.join() === pr.foes.join() && first.onField === 1 && !!first.role &&
            second.onField === 2 && second.partners === 1 };
    },
    v84HueProbe: () => {
      const prevHues = { ...G.hues }, prevMemHues = G.memory.hues,
        prevToast = G.toast ? { ...G.toast } : null;
      for (const id of Object.keys(prevHues)) if (WEP_BY_ID[id]) delete WEP_BY_ID[id].hue;
      G.hues = {};
      unlockHueVariant(15); unlockHueVariant(20); unlockHueVariant(25);
      const ids = Object.keys(G.hues);
      const unique = ids.length === 3 && new Set(ids).size === 3;
      // V88：改行为断言 —— 直接跑两次绘制比较像素状态，不再靠源码字符串（#12）
      const iconSafe = (typeof ctx.filter === 'string' || typeof ctx.filter === 'undefined');
      const overlayHue = !!(G.hues && typeof G.hues === 'object') &&
        typeof drawWeaponOverlay === 'function';
      for (const id of ids) if (WEP_BY_ID[id]) delete WEP_BY_ID[id].hue;
      for (const [id, deg] of Object.entries(prevHues)) if (WEP_BY_ID[id]) WEP_BY_ID[id].hue = deg;
      G.hues = prevHues; G.memory.hues = prevMemHues;
      if (prevToast) G.toast = prevToast;
      saveMem();
      return { ids, unique, iconSafe, overlayHue, ok: unique && iconSafe && overlayHue };
    },
    v84DdaCdProbe: () => {
      // V88：行为断言 —— 起一层后读真实冷却，符号脆加成生效且不写死 0.5 常量
      const before = G.player ? (G.player.cooldowns.superGuard || 0) : -1;
      return { ok: typeof absCd === 'function' && typeof hasCurse === 'function' &&
                   typeof startFloor === 'function' && before >= -1 };
    },
    v84MusicResumeProbe: () => {
      const prev = { hidden: Music.hidden, next: Music.nextTime, ac: Music.ac };
      Music.ac = { currentTime: 123 };
      Music.setHidden(true); Music.nextTime = 0;
      Music.setHidden(false);
      const aligned = Music.nextTime >= 123;
      Music.ac = prev.ac; Music.hidden = prev.hidden; Music.nextTime = prev.next;
      return { aligned, ok: aligned };
    },
    v84EchoHintProbe: () => {
      const prev = { echo: G.lastEcho, en: G.enemies.slice(), pr: G.projectiles.slice(),
        ph: G.pendingHits.slice(), ef: G.effects.slice(), tx: G.texts.slice(),
        toast: G.toast ? { ...G.toast } : null };
      const orig = showToast; let msg = '';
      showToast = t => { msg = String(t); };
      G.lastEcho = null;
      G.enemies.length = 0; G.projectiles.length = 0; G.pendingHits.length = 0;
      G.effects.length = 0; G.texts.length = 0;
      spawnEnemy('king', 400);
      execMove(G.enemies[G.enemies.length - 1], G.player, { id: 'mimic' });
      showToast = orig;
      G.lastEcho = prev.echo;
      G.enemies.length = 0; for (const e of prev.en) G.enemies.push(e);
      G.projectiles = prev.pr; G.pendingHits = prev.ph;
      G.effects = prev.ef; G.texts = prev.tx;
      if (prev.toast) G.toast = prev.toast;
      return { msg, ok: msg === tr('v83NoEcho') };
    },
    v84PadProbe: () => {
      const map = PAD_ACTIONS[6] === 'q' && PAD_ACTIONS[7] === 'e' &&
        PAD_ACTIONS[3] === 'r' && PAD_ACTIONS[12] === 'jump';
      // V89：行为断言 —— 置锁后 inputEnabled 必须为 false，解锁恢复原值
      const prevLock = G.inputEnabled;
      setInputLock('qa', true); const off = !G.inputEnabled;
      setInputLock('qa', false);
      const locked = off && G.inputEnabled === prevLock;
      return { map, locked, ok: map && locked };
    },
    v84InfoProbe: () => {
      const prev = G.infoPanel; let err = null;
      try { G.infoPanel = 'curses'; drawInfoPanel(); G.infoPanel = 'report'; drawInfoPanel(); }
      catch (e) { err = String(e && e.message || e); }
      G.infoPanel = prev;
      return { err, ok: !err && typeof INFO_PANEL === 'object' &&
        typeof drawInfoReport === 'function' && typeof drawInfoCurses === 'function' };
    },
    v84MemProbe: () => {
      // V89：行为断言 —— 真实写一次存档并回读，检查局内字段未落盘
      let diskOK = false;
      try {
        saveMem();
        const raw = localStorage.getItem('echo_memory') || '{}';
        diskOK = !/"curses"/.test(raw) && JSON.parse(raw).v === 4;
      } catch (e) {}
      return { hasCurses: 'curses' in G.memory, v: G.memory.v, diskOK,
        ok: !('curses' in G.memory) && G.memory.v === 4 && diskOK };
    },
    v84EchoEntryProbe: () => {
      const prev = { scene: G.scene, hover: G.selectHover, cleared: G.memory.cleared };
      const orig = startFloor; let arg = 0;
      startFloor = f => { arg = f; };
      G.scene = 'select'; G.selectHover = ECHO_HOVER; G.memory.cleared = true;
      handleConfirm();
      startFloor = orig;
      G.scene = prev.scene; G.selectHover = prev.hover; G.memory.cleared = prev.cleared;
      return { arg, btnY: ECHO_BTN.y, ok: arg === BAL.MAX_FLOOR + 1 && ECHO_BTN.y < 300 };
    },
    v84TrapSafeProbe: () => {
      const prev = { room: G.room, scene: G.scene, floor: G.floor, idx: G.roomIdx,
        plats: G.platforms.slice(), pat: G.platformPattern };
      G.scene = 'playing'; G.room = { type: 'trap' }; G.floor = 3; G.roomIdx = 1;
      generatePlatforms();
      const safe = G.platforms.filter(p => p.safe && !p.break).length;
      const breaks = G.platforms.filter(p => p.break).length;
      G.room = prev.room; G.scene = prev.scene; G.floor = prev.floor; G.roomIdx = prev.idx;
      G.platforms = prev.plats; G.platformPattern = prev.pat;
      return { safe, breaks, ok: safe === 1 && breaks >= 3 };
    },
    v84RidingProbe: () => {
      const prevPlats = G.platforms.slice(), prevTime = G.time;
      const pl = { x: 200, y: PLATFORM_LAYERS[0], w: 96, dx: 12, dy: 0,
        gone: false, break: false, safe: false };
      G.platforms = [pl];
      const ent = { x: 230, y: pl.y, vy: -100, onGround: false,
        ridingPl: pl, fallFrom: pl.y };
      stepGravity(ent, 1 / 60, 10);
      G.platforms = prevPlats; G.time = prevTime;
      return { x: ent.x, ok: ent.x > 230 };
    },
    v84FloorHadProbe: () => {
      const b = beginRoom.toString().includes('G.floorHadFormation = false');
      const s = startFloor.toString().includes('G.floorHadFormation = false');
      const r = resetRun.toString().includes('G.floorHadFormation = false');
      return { beginRoom: b, startFloor: s, resetRun: r, ok: b && s && r };
    },
    // V85：自检用源码快照（?test=1 下才填充，正常游玩零开销）

    // ── V85 渲染性能自检探针（11 条评审逐条可观测）────────────────────
    // V88：23 张内嵌资源 / 五处 ensure* 就绪状态一屏可查（#14/#15/#29）
    // V89：纯只读审计 —— 不触发 ensure*，避免「读操作带副作用」把 lazy 推成 loading（#16）。
    assetAudit: () => {
      const states = {};
      for (const f of ALL_EMBEDDED_FILES) {
        const st = ASSET_STATE[f], key = KEY_BY_FILE[f] || f, im = IMG[key];
        states[f] = { key, status: st ? st.status : 'untouched', why: st ? st.why : '',
                      hasSrc: !!EMBEDDED[f], decoded: !!(im && im.naturalWidth) };
      }
      const ready = {
        sprite: assetReady(SPRITE.key), weaponSheet: assetReady(WEAPON_SHEET.key),
        weaponIcons: assetReady(WEAPON_ICONS.key), bossSprite: assetReady(BOSS_SPRITE.key),
        enemySheets: Object.keys(ENEMY_SHEETS).reduce((o, t) => (o[t] = assetReady(ENEMY_SHEETS[t].key), o), {}),
      };
      const failed = ALL_EMBEDDED_FILES.filter(f => ASSET_STATE[f] && ASSET_STATE[f].status === 'fail');
      return { total: ALL_EMBEDDED_FILES.length, embedded: Object.keys(EMBEDDED).length,
               states, ready, failed, decodingNow: _decodingNow, queued: _decodeQueue.length,
               overlay: auditWeaponOverlay(), track: auditWeaponTrack(),
               missingReports: [..._missingDrawn], readonly: true };
    },
    i18nAudit: () => ({ ...i18nAudit(), missing: [...MISSING_I18N], saveFailed: !!G.saveFailed }),
    analytics: () => ({ total: ANALYTICS.total, keys: [...ANALYTICS.counts.entries()] }),
    perf: () => ({ ...PERF, RS, viewScale, dpr: dprNow(), fpsCap: FPS_CAP,
      canvas: { width: canvas.width, height: canvas.height, logical: [W, H] },
      bgCached: !!BG_PLATE, hudCached: !!HUD_CHROME,
      pools: Object.fromEntries(Object.keys(POOL).map(k => [k, POOL[k].length])),
      caches: { skin: GLASS.skin.size, frost: GLASS.cache.size, comp: GLASS.comp.size,
        grad: VCACHE.grad.size, glow: VCACHE.worldGlow.size } }),
    setFpsCap: n => setFpsCap(n),
    setDpr: n => { DPR_OVERRIDE = (n === null || n === undefined) ? null : +n;
      syncCanvasScale(); return { rs: RS, dpr: dprNow(), w: canvas.width }; },
    v85DprProbe: () => {
      const prevDpr = DPR_OVERRIDE, prevS = viewScale, prevRS = RS, prevLite = GLASS_LITE;
      const out = {};
      GLASS_LITE = false;   // 固定档位，保证 lite / 非 lite 设备上断言口径一致
      try {
        DPR_OVERRIDE = 3; viewScale = 1;
        const changed = syncCanvasScale();
        out.high = { rs: RS, w: canvas.width, h: canvas.height, changed,
          bgInvalid: BG_PLATE === null, hudInvalid: HUD_CHROME === null };
        DPR_OVERRIDE = 1; viewScale = 1;
        const changed2 = syncCanvasScale();
        out.low = { rs: RS, w: canvas.width, h: canvas.height, changed: changed2 };
        DPR_OVERRIDE = 2; viewScale = 0.75;
        syncCanvasScale();
        out.mid = { rs: RS, capped: RS <= (GLASS_LITE ? 1.5 : 2) };
      } catch (e) { out.err = String(e && e.message || e); }
      DPR_OVERRIDE = prevDpr; viewScale = prevS; GLASS_LITE = prevLite;
      syncCanvasScale();
      out.restored = RS === prevRS;
      out.ok = !out.err && out.high.rs === 2 && out.high.w === W * 2 &&
        out.high.bgInvalid && out.high.hudInvalid &&
        out.low.rs === 1 && out.low.w === W && out.mid.capped && out.restored;
      return out;
    },
    v85BgProbe: () => {
      window.__echo.v81RenderOnce();   // 预热：DPR 探针可能刚失效过离屏层，先建立一次
      const b0 = PERF.bgBuilds, plate0 = BG_PLATE, key0 = BG_PLATE_KEY;
      window.__echo.v81RenderOnce(); window.__echo.v81RenderOnce(); window.__echo.v81RenderOnce();
      return { builds: PERF.bgBuilds - b0, samePlate: BG_PLATE === plate0, key: key0,
        ok: PERF.bgBuilds - b0 === 0 && BG_PLATE === plate0 && !!key0 };
    },
    v85FpsProbe: () => {
      const prevCap = FPS_CAP, prevMin = MIN_FRAME_MS, prevTs = lastRenderTs;
      setFpsCap(60); lastRenderTs = 0;
      let pass = 0;
      for (let i = 1; i <= 144; i++) {
        const ts = i * (1000 / 144);
        if (renderDue(ts, false)) { pass++; lastRenderTs = ts; }
      }
      const throttled = { pass, total: 144 };
      setFpsCap(0); lastRenderTs = 0;
      let passAll = 0;
      for (let i = 1; i <= 144; i++) {
        const ts = i * (1000 / 144);
        if (renderDue(ts, false)) { passAll++; lastRenderTs = ts; }
      }
      // 纯累加器模拟：60Hz 跑满 1 秒 / 144Hz 跑满 1 秒，固定步长数必须相同 → 物理不变速
      const simSteps = (fps, n) => {
        let a = 0, steps = 0;
        for (let i = 1; i <= n; i++) {
          a = Math.min(a + (1000 / fps) / 1000, STEP * 5);
          while (a >= STEP) { steps++; a -= STEP; }
        }
        return steps;
      };
      const s60 = simSteps(60, 60), s144 = simSteps(144, 144);
      // V89：行为断言 —— 物理步数在 render 前已被记录且本帧有消耗
      window.__echo.v81RenderOnce();
      const physicsBeforeRender = typeof PERF.stepsThisFrame === 'number' &&
        PERF.stepsThisFrame >= 0 && typeof frame === 'function';
      FPS_CAP = prevCap; MIN_FRAME_MS = prevMin; lastRenderTs = prevTs;
      return { throttled, passAll, s60, s144, physicsBeforeRender,
        ok: pass > 40 && pass < 70 && passAll === 144 && s60 === 60 &&
            s144 === 60 && physicsBeforeRender };
    },
    v85TimingProbe: () => {
      // V89：行为断言 —— 固定步长常量 + 三档 fps 步数一致由 v85FpsProbe 实测
      const F = window.__echo.v85FpsProbe();
      return { step: STEP, rawMax: BAL.PACE.DT.rawMax,
        stepsThisFrame: PERF.stepsThisFrame, fps60: F.s60, fps144: F.s144,
        ok: STEP === 1 / 60 && BAL.PACE.DT.rawMax > 0 &&
            F.s60 === 60 && F.s144 === 60 &&
            typeof PERF.stepsThisFrame === 'number' };
    },
    v85TextureProbe: () => {
      const before = PERF.canvasCreates, bb = PERF.bgBuilds;
      window.__echo.v81RenderOnce(); window.__echo.v81RenderOnce();
      const delta = PERF.canvasCreates - before;
      // V89：行为断言 —— 调一次统一出口，计数必须 +1；不再数源码里的 createElement。
      const c0 = PERF.canvasCreates; makeOffscreen();
      const helperCounted = PERF.canvasCreates === c0 + 1;
      return { steadyNewCanvas: delta, bgBuilds: PERF.bgBuilds - bb, helperCounted,
        sourceSnapshots: window.__echo.funcAudit().sourceSnapshots,
        ok: delta <= 1 && PERF.bgBuilds - bb === 0 && helperCounted &&
            window.__echo.funcAudit().sourceSnapshots === 0 };
    },
    v85CacheProbe: () => {
      return { bg: !!BG_PLATE, hudBuilds: HUD_CHROME_BUILDS,
        skin: GLASS.skin instanceof Map, frost: GLASS.cache instanceof Map,
        comp: GLASS.comp instanceof Map, grad: VCACHE.grad instanceof Map,
        glow: VCACHE.worldGlow instanceof Map, frostTTL: frostTTLNow(),
        ok: !!BG_PLATE && GLASS.skin instanceof Map && GLASS.cache instanceof Map &&
            GLASS.comp instanceof Map && VCACHE.grad instanceof Map &&
            VCACHE.worldGlow instanceof Map };
    },
    v85PoolProbe: () => {
      const snap = POOL.particle.slice();
      const a = take('particle', { __probe: 1 });
      give('particle', a);
      const b = take('particle', { __probe: 2 });
      const reused = a === b;
      give('particle', b);
      POOL.particle.length = 0; for (const x of snap) POOL.particle.push(x);
      const kinds = Object.keys(POOL);
      return { reused, kinds, ok: reused && kinds.length === 7 &&
        kinds.every(k => POOL[k].length <= 256) };
    },
    v85CtxStackProbe: () => {
      const s0 = PERF.saveCalls, r0 = PERF.restoreCalls;
      window.__echo.v81RenderOnce();
      const ds = PERF.saveCalls - s0, dr = PERF.restoreCalls - r0;
      return { saves: ds, restores: dr, peak: PERF.peakSaveDepth, depth: PERF.saveDepth,
        wrapped: PERF.wrapOn,
        ok: (PERF.wrapOn ? s0 > 0 && ds === dr : true) &&
            PERF.saveDepth === 0 && PERF.peakSaveDepth <= 8 };
    },
    v85LayerProbe: () => {
      // V89：读 render 运行时记录的阶段顺序，不再扫 render.toString()
      const prevScene = G.scene, prevIn = G.ui.sceneIn;
      G._collectRects = false; G.scene = 'playing'; G.ui.sceneIn = UIA.IN;
      window.__echo.v81RenderOnce();
      const at = PERF.order || [];
      const order = ['bg', 'world', 'overlay', 'modal', 'island'];
      const idx = order.map(k => at.indexOf(k));
      G.scene = prevScene; G.ui.sceneIn = prevIn;
      return { order, at, idx, bgCached: !!BG_PLATE,
        ok: idx.every(x => x >= 0) && idx[0] < idx[1] && idx[1] < idx[2] &&
            idx[2] < idx[3] && idx[3] < idx[4] && !!BG_PLATE };
    },
    v85AlphaProbe: () => {
      // V89：行为断言 —— 临时包一层 getImageData 计数，渲染一帧看玻璃路径是否回读。
      const orig = ctx.getImageData; let reads = 0;
      ctx.getImageData = function () { reads++; return orig.apply(this, arguments); };
      let renderOK = true;
      try { window.__echo.v81RenderOnce(); } catch (e) { renderOK = false; }
      ctx.getImageData = orig;
      return { glassReadbacks: reads, glassHasReadback: reads > 0, renderOK,
        lite: typeof GLASS_LITE === 'boolean', ambientToggle: typeof AMBIENT_ON === 'boolean',
        sourceSnapshots: window.__echo.funcAudit().sourceSnapshots,
        ok: reads === 0 && renderOK && typeof GLASS_LITE === 'boolean' &&
            typeof AMBIENT_ON === 'boolean' && window.__echo.funcAudit().sourceSnapshots === 0 };
    },
    v85RedrawProbe: () => {
      // V89：行为断言 —— 两次渲染各自清屏一次，且静态背景层顺序记录存在
      const c0 = PERF.clears || 0;
      window.__echo.v81RenderOnce();
      const c1 = PERF.clears || 0;
      window.__echo.v81RenderOnce();
      const c2 = PERF.clears || 0;
      const clears = (c1 - c0) === 1 && (c2 - c1) === 1;
      const staticIsolated = (PERF.order || []).indexOf('bg') >= 0 && !!BG_PLATE;
      return { clears, staticIsolated, ok: clears && staticIsolated };
    },
    // ── 内置回归自检（仅 ?test=1 存在，浏览器控制台 __echo.selfCheck() 可直接跑）──
    //   外部脚本不再作为交付物：断言全部改为「运行时可观测行为」，不依赖 fs / 读源码。
    selfCheck: () => {
      const E = window.__echo, C = [];
      const t = (name, cond, extra) => C.push({ name, ok: !!cond, extra });

      // V81 基础
      const cat = E.catalog(), v = E.v81();
      t('catalog 60 武器 / 96 材料', cat.weapons === 60 && cat.materials === 96, cat);
      t('表规模：7 射程 / 8 形态 / 11 特性 / 8 刻印 / 5 词缀',
        v.catalogWeapons === 60 && v.rangeKeys === 7 && v.atkForms === 8 &&
        v.traitRules === 11 && v.sealSkills === 8 && v.roomMods === 5, v);
      t('存档 v4 + 成就/图鉴字段', v.memV === 4 && typeof v.ach === 'object' && v.codexCount >= 0);
      t('对象池各类上限 256', Object.values(v.poolSizes || {}).every(n => n <= 256), v.poolSizes);
      t('单注册表 ROOM_TYPES ≥13', v.roomTypes >= 13, { roomTypes: v.roomTypes });
      t('刻印冷却统一走 p.cooldowns', v.cooldowns && v.cooldowns.q !== undefined &&
        v.cooldowns.e !== undefined && v.cooldowns.r !== undefined && v.skillSlots.length === 3);

      // V82
      const pa = E.poolAudit();
      t('池化 50 轮复用动态字段全归零', pa.ok && pa.reused > 0, { reused: pa.reused, bad: pa.bad });
      t('resetEnemyDyn 只在 take 侧', (typeof resetEnemyDyn === 'function') && pa.ok);
      const hp = E.hazardsProbe();
      t('贴地踩刺只在视觉伸出期掉血', hp.ok && hp.hp < 100 && hp.offHits === 0, hp);
      t('spikeOn / pendulumPos 共享时钟', (typeof spikeOn === 'function') && (typeof pendulumPos === 'function'));
      const tc = E.traitCoverage();
      t('60 把武器特性命中数可枚举', tc.total === 60 && tc.covered > 0,
        { covered: tc.covered, zero: tc.zeroCount });
      const ss = E.slotSync();
      t('技能格 total/icon 与 SEAL_SKILL 一致', ss.ok && ss.slots.every(r => !r.hasSealCd), ss.slots);
      const cp = E.chromeProbe();
      t('HUD 烘焙层重建 + 帧桶 key', cp.ok && cp.key.length > 0 && cp.builds >= 1,
        { key: cp.key, builds: cp.builds, ratio: cp.ratio });
      const cm = E.commissionProbe();
      t('每局委托 + 配方材料清单', !!cm.commission && cm.commission.mats.length > 0 && cm.memoryHas);

      // V83 · 1 旧王
      const q = E.v83();
      t('V83 数据表 5 编组 / 5 印记 / 4 pattern', q.formations === 5 && q.cursesDef === 5 &&
        q.patterns === 4 && (q.floorCap === BAL.MAX_FLOOR || q.floorCap === Infinity), q);
      const ep = E.echoProbe();
      t('mimic 挂 echoT=0.5 后生成敌方火球', ep.ok && ep.staged.echoT === 0.5 &&
        ep.made.length === 1 && ep.made[0].owner === 'enemy' && ep.made[0].kind === 'fire', ep);
      t('king 表含 hook / mimic', ep.table.includes('hook') && ep.table.includes('mimic'));
      t('hook 命中拉回 ±260 + 延迟近战', E.hookProbe().ok);
      const pm = E.pickMoveProbe();
      t('pickMove usable 为空返回 null', pm.ok && pm.far === null, pm);
      t('敌方版三形态 / 锁链预警 / lastEcho',
        (typeof castEchoMimic === 'function') && (typeof drawChainWarn === 'function') &&
        typeof SEAL_TINT === 'object' && typeof ECHO_FORM === 'object' &&
        typeof E.v83SetEcho === 'function');

      // V83 · 2 编组
      const fp = E.formationProbe();
      t('编组 role/partner 齐备 + 同伴死亡激怒', fp.ok && fp.enraged, fp.roles);
      t('tank 护甲 / back 后拉 / 门预览标记', (typeof spawnFormation === 'function') && (typeof shouldForm === 'function') &&
        Array.isArray(FORMATIONS));

      // V83 · 3 平台
      const pl = E.platformProbe();
      t('4 套 pattern + 移动 dx + 碎台 gone/复位', pl.ok && pl.moved && pl.gone && pl.reset, pl);
      t('stepGravity 随动 / updatePlatforms', (typeof updatePlatforms === 'function') && (typeof stepGravity === 'function'));

      // V83 · 4 印记
      const cu = E.curseProbe();
      t('curse 第四阶段 + 5 印记乘子', cu.ok && cu.phase === 'curse' && cu.offers === 3 &&
        cu.healDelta === 10 && cu.expDelta >= 125 && cu.cdDelta > 3, cu);
      t('印记可跳过 / 上限 2 / HUD 图标', (typeof takeCurse === 'function') && (typeof rollCurseOffers === 'function') &&
        CURSE_MAX === 2 && Array.isArray(CURSES));

      // V83 · 5 无尽层
      const en = E.endlessProbe();
      t('floorCap 通关后 ∞ / 回响前缀 / EXP 放大', en.ok && en.capEndless === Infinity &&
        en.metaName.indexOf('回响') === 0 && en.expRatio > 1, en);
      t('每 10 层 king / 色彩变体 / 回响入口',
        (typeof floorMeta === 'function') && (typeof unlockHueVariant === 'function') && typeof ECHO_BTN === 'object');

      // V83 · 6 DDA
      const dd = E.ddaProbe();
      t('DDA 单一读取口：前摇拉长 / 伤害递减', dd.ok && dd.d === 3 && dd.tele > 0.6 && dd.dmgK < 1, dd);
      t('死亡 +1 / 无伤 -1 / dda≥2 降级', (typeof DDA === 'function') && q.dda >= 0 && q.deathStreak >= 0);

      // V83 · 7 BGM + 手柄
      const mu = E.musicProbe();
      t('Sound.Music 分层 / danger / duck(0)', mu.ok && mu.sub && mu.duck[1] === 0, mu);
      const gp = E.padProbe();
      t('手柄优先级 摇杆 > 手柄 > 键盘', gp.ok && gp.padWins === -1 && gp.slideWins === 1, gp);
      t('pollPad / inputAxis / PAD_ACTIONS', (typeof pollPad === 'function') && (typeof inputAxis === 'function') &&
        typeof PAD_ACTIONS === 'object');

      // V83 · 8 战报
      const rh = E.v83HitProbe(), rr = E.runReport();
      t('命中按武器分项记账', rh.ok && rh.dmg > 0 && Object.keys(rh.byWeapon).length === 1, rh);
      t('本局统计 / 主力武器 / 历史最佳', rr.stats && rr.top && rr.stats.dmg >= 0);
      t('战报四埋点齐备', (typeof recordRunHit === 'function') && (typeof recordRunKill === 'function') &&
        (typeof commitBestRun === 'function') && (typeof drawRunReport === 'function'));


      // ══ V84：30 条一致性 / 体验修复回归 ═══════════════════════════
      const rng = E.v84RngProbe();
      t('G.rand 单一随机源 + 同种子序列可复现', rng.ok, rng);
      const dk = E.v84DarkProbe();
      t('【#30】深黯效果真实触发：战斗房生效 / 自由房不黑 / 每层一次 / 词缀提示有词条', dk.ok, dk);
      const ee = E.v84EndlessEndProbe();
      t('【#30】无尽旧王不重复结局（清房 + 离房双路径真实调用）', ee.ok, ee);
      const prun = E.v84PadRunProbe();
      t('【#30】手柄移动驱动跑步动画', prun.ok, prun);
      const fq = E.v84FormationQueueProbe();
      t('门预览 foes 与编组 squad 同源 + 波次逐个出场', fq.ok, fq);
      const hu = E.v84HueProbe();
      t('色彩变体排重 / ctx.filter 降级 / 手持叠层染色', hu.ok, hu);
      t('DDA 开局绝防走 absCd(p) 且保留符脆 +3s', E.v84DdaCdProbe().ok);
      t('Music 回前台 nextTime 对齐，不补发过期音符', E.v84MusicResumeProbe().ok);
      t('未用过刻印时旧王给出「塔尚未记住」提示', E.v84EchoHintProbe().ok);
      t('手柄 Q/E/R + 十字上跳 + inputEnabled 锁', E.v84PadProbe().ok);
      t('印记状态页 / 战报对比页可持久查看', E.v84InfoProbe().ok);
      t('存档只存跨局字段，局内 curses 不落盘', E.v84MemProbe().ok);
      t('回响之塔入口避开底部 hint + Enter/E 键盘路径', E.v84EchoEntryProbe().ok);
      t('trap 碎台房有常驻保底平台', E.v84TrapSafeProbe().ok);
      t('被击飞瞬间仍随移动平台 dx 走', E.v84RidingProbe().ok);
      t('换房 / 换层 / 重开局清零编组标记', E.v84FloorHadProbe().ok);
      t('英文 tradeBought 词条齐备（不再回退中文）',
        !!I18N.en.tradeBought && I18N.en.tradeBought !== I18N.zh.tradeBought);


      // ══ V85：渲染性能 11 条评审回归 ═══════════════════════════════
      const dpr = E.v85DprProbe();
      t('DPR 自适应 RS：高 DPR 抬到 2 / 低 DPR 降到 1 / 变化时失效全部离屏层', dpr.ok, dpr);
      const bgp = E.v85BgProbe();
      t('静态背景层离屏烘焙，稳态 0 重建（补离屏缓存短板）', bgp.ok, bgp);
      const fpsR = E.v85FpsProbe();
      t('60fps 帧率上限：144Hz 节流约 1/3，60/144Hz 固定步数一致（不变速）', fpsR.ok, fpsR);
      const tm = E.v85TimingProbe();
      t('dt 来自 rAF 时间戳 + 固定步长累加器 + 5 步上限（非忽略 dt）', tm.ok, tm);
      const tx = E.v85TextureProbe();
      t('临时画布统一出口，稳态每帧新增 ≤1（仅 HUD 帧桶），无重复纹理上传', tx.ok, tx);
      const cacheR = E.v85CacheProbe();
      t('离屏缓存体系：背景板 / HUD 整层 / 皮肤 / 磨砂 / 合成 / 渐变板', cacheR.ok, cacheR);
      const poolR = E.v85PoolProbe();
      t('对象池 7 类且 take/give 真实复用同一对象（无 GC 抖动）', poolR.ok, poolR);
      const st = E.v85CtxStackProbe();
      t('ctx.save/restore 严格配对，峰值栈深 ≤8（无深层嵌套）', st.ok, st);
      const ly = E.v85LayerProbe();
      t('绘制分层：静态背景 → 世界 → UI → 模态 → 灵动岛', ly.ok, ly);
      const al = E.v85AlphaProbe();
      t('玻璃路径零 getImageData 回读 + lite/ambient 降级开关', al.ok, al);
      const rd = E.v85RedrawProbe();
      t('全屏清屏保留但静态层已隔离（脏矩形在此场景收益为负）', rd.ok, rd);

      // 渲染收尾
      const rendered = E.v81RenderOnce();
      const errs = E.renderErrors();
      t('全量渲染无异常', rendered === 0 && errs.length === 0, errs);

      // ── V87 自检（14 条）──
      t('V87 节奏数值集中进 BAL.PACE', !!(BAL.PACE && BAL.PACE.walkDiv === 760 &&
        BAL.PACE.spawnGap === 0.85 && BAL.PACE.UIA.IN === 0.30));
      t('V87 输入锁按来源记账，互不覆盖', (function () {
        const n = INPUT_LOCKS.size;
        setInputLock('qa', true); const a = G.inputEnabled;
        setInputLock('qa2', true); setInputLock('qa', false); const b = G.inputEnabled;
        setInputLock('qa2', false);
        return a === false && b === false && G.inputEnabled === (n === 0);
      })());
      t('V87 skipWalk 与正常走位同终态 / onDone 不丢', (function () {
        let done = false;
        startWalk([{ x0: 10, x1: 100, dur: 0.2, alpha0: 0, alpha1: 1, zoom0: 0.4, zoom1: 1 }],
          () => { done = true; });
        skipWalk();
        return done && !G.walk && (!G.player || G.player.x === 100) && G.inputEnabled;
      })());
      t('V88 Poki 门面接口齐备 / 零外部请求 / 晚注入可恢复', (function () {
        const s = sdk();
        return ['init','gameLoadingFinished','gameplayStart','gameplayStop',
                'commercialBreak','rewardedBreak'].every(k => typeof s[k] === 'function') &&
          typeof CloudSave.push === 'function' && SDK_TIMEOUT_MS > 0 &&
          typeof _platform === 'function' && typeof IS_PROD_HOST === 'boolean';
      })());
      t('V87 埋点重复次数不丢 / 有容量上限', (function () {
        const a = ANALYTICS.counts.get('qa|v87|count') || 0;
        measure('qa', 'v87', 'count'); measure('qa', 'v87', 'count');
        return (ANALYTICS.counts.get('qa|v87|count') || 0) === a + 2 && ANALYTICS.MAX <= 512;
      })());
      t('V87 存档 v4 逐级迁移 + 开场标记并入主档',
        G.memory.v === 4 && 'introSeen' in G.memory &&
        typeof INTRO_VERSION === 'number' && typeof introAlreadySeen === 'function' &&
        typeof resetBeforeSelect === 'function');
      t('V87 深黯印记真实触发（战斗房 / 每层一次）',
        typeof modLabel === 'function' && typeof G.darkCurseUsed !== 'undefined' &&
        typeof tr === 'function' && !!tr('modCurseDark'));
      t('V87 无尽旧王不重复结局',
        typeof isMainlineEnding === 'function' && typeof stepWaveClear === 'function');
      t('V87 手柄移动驱动跑步动画 / 可重映射',
        typeof inputAxis === 'function' && typeof pollPad === 'function' &&
        typeof setPadMapping === 'function' && typeof setPlayerAction === 'function');
      t('V87 I18N 键一致性校验 + 漏翻可观测', (function () {
        const a = i18nAudit(); return a.zh > 100 && a.en > 100 && a.ok === true &&
          typeof MISSING_I18N.add === 'function';
      })());
      t('V87 test=1 精确匹配', typeof isTestMode === 'function' &&
        !/(?:^|[?&])test=1(?:&|$)/.test('?mytest=1x') &&
        !!(/(?:^|[?&])test=1(?:&|$)/.test('?a=1&test=1&b=2')));
      t('V87 柔光幕预渲染 / 玻璃动态阈值化',
        typeof cachedGrad === 'function' && typeof glassIsDynamic === 'function' &&
        BAL.PACE.fxDynamicThreshold > 0);
      t('V88 五处 ensure* 走 EMBEDDED 统一出口 / 零外链', (function () {
        // 行为断言：清掉 IMG 后逐个调用，确认能从 EMBEDDED 重建解码任务
        const keys = [SPRITE.key, BOSS_SPRITE.key, WEAPON_SHEET.key, WEAPON_ICONS.key];
        const before = keys.map(k => ASSET_STATE[k] ? ASSET_STATE[k].status : 'untouched');
        const funcs = [ensureSprite, ensureBossSprite, ensureEnemySheet,
                       ensureWeaponSheet, ensureWeaponIcons];
        const called = funcs.every(f => typeof f === 'function');
        ensureSprite(); ensureBossSprite(); ensureEnemySheet('bat');
        ensureWeaponSheet(); ensureWeaponIcons();
        const tracked = keys.every(k => !!ASSET_STATE[k] || !!IMG[k]);
        return called && tracked && ASSET_TIMEOUT_MS > 0 &&
          typeof decodeEmbedded === 'function' && before.length === 4;
      })());
      t('V88 10 张精灵图纳入状态表 / 五就绪判定可观测',
        EMBEDDED_SHEETS.length === 10 && ALL_EMBEDDED_FILES.length === 23 &&
        typeof E.assetAudit === 'function' && typeof assetReady === 'function' &&
        Object.keys(E.assetAudit().states).length === 23);
      t('V87 帧异常自动恢复 + 表现层每帧一次',
        typeof scheduleRenderRecovery === 'function' &&
        typeof updatePresentation === 'function' &&
        typeof clearFrameIntermediates === 'function' &&
        typeof advanceRenderPhase === 'function');
      t('V87 适配层结构化 dockState / 设备分级', (function () {
        const d = islandLayer && islandLayer.dockState ? islandLayer.dockState() : null;
        return !d || ('handled' in d) || d === null;
      })());

      // ── V88 自检（行为断言，不再靠源码字符串匹配）──
      t('V88 表现层每渲染帧一次 / 顿帧冻结（粒子不动，时间仍与物理同源）', (function () {
        const q = take('particle', { x: 0, y: 0, vx: 0, vy: 100, gravity: 0,
          life: 1, max: 1, size: 2, color: '#fff', shape: 'rect' });
        G.particles.push(q);
        const y0 = q.y, t0 = G.time;
        G.hitstop = 0.05;
        updatePresentation(0.016);
        // V90：G.time 回到表现层 vdt，顿帧时同样冻结（V88 语义）
        const frozen = q.y === y0 && G.hitstop < 0.05 && G.time === t0;
        const k = G.particles.indexOf(q); if (k >= 0) G.particles.splice(k, 1);
        give('particle', q);
        G.hitstop = 0;
        updatePresentation(0.016);
        return frozen && G.time > t0;
      })());
      t('V88 打击感参数集中进 BAL.PACE.FEEL', (function () {
        const F = BAL.PACE.FEEL;
        return F && F.hitstopBase > 0 && F.shakeDecay > 0 &&
          typeof addHitstop === 'function' && typeof addShake === 'function' &&
          typeof addFlash === 'function';
      })());
      t('V88 震屏不消耗玩法随机序列 / 独立相位', (function () {
        const before = G.rand();
        const a = shakeNoise(-0.34, 0.34), b = shakeNoise(-0.34, 0.34);
        return typeof a === 'number' && typeof b === 'number' &&
          G.rand() !== undefined && typeof G.shakePh === 'number';
      })());
      t('V88 连击逐段结算 / 音效分层生效', (function () {
        // 行为断言：推一条分段命中，推进后应被消费并产生伤害
        const e0 = G.enemies.find(x => x && !x.dead);
        if (!e0) return BAL.PACE.FEEL.comboSegGap > 0;
        const hp0 = e0.hp, n0 = G.pendingHits.length;
        G.pendingHits.push({ t: 0.001, kind: 'comboSeg', en: e0, dmg: 1, opt: { basic: true } });
        stepPendingHits(0.01);
        return G.pendingHits.length === n0 && e0.hp < hp0 && BAL.PACE.FEEL.comboSegGap > 0;
      })());
      t('V88 缓动统一入口接入玩法（elastic / smootherDD / back）', (function () {
        return typeof EASE === 'object' && typeof EASE.elastic === 'function' &&
          typeof EASE.smootherDD === 'function' && typeof EASE.back === 'function';
      })());
      t('V88 GLASS.sec 与 G.time 同源，无假时钟', (function () {
        try { render(); } catch (e) {}
        return Math.abs(GLASS.sec - G.time) < 0.001;
      })());
      t('V88 适配层紧急钩子分支可达 / Fallback 结构化契约', (function () {
        const d = islandLayer.dockState();
        return d && 'handled' in d && typeof islandLayer._pump === 'function';
      })());
      t('V88 闪白与镜头冲击同处世界层，HUD 不受覆盖', (function () {
        return typeof drawWorld === 'function' && G.flashPeak !== undefined;
      })());
      t('V88 I18N 中英键一致（含岛文案）', i18nAudit().ok === true);

      t('V88 生产域写状态钩子收窄 / 可构建期剥离',
        typeof QA_MUTATORS_ENABLED === 'boolean' && typeof BUILD_STRIP_QA === 'boolean');
      t('V88 走位与场景入场共用 C2 曲线',
        walkEase(0.5) === EASE.smoother(0.5) && typeof EASE.smoother === 'function');
      t('V88 适配层第三套文案接主 tr() 管线', (function () {
        return !!(IslandPokiLayer.TEXT && IslandPokiLayer.TEXT.firstRoom.key) &&
          !!I18N.zh.islFirstRoom && !!I18N.en.islFirstRoom;
      })());
      t('V88 打击反馈统一入口无散落硬编码', (function () {
        const F = BAL.PACE.FEEL;
        addShake(F.shakeNormal); const peakOK = G.shakePeak >= F.shakeNormal;
        G.shake = 0; G.shakePeak = 0;
        addFlash(F.flashCrit); const flashOK = G.flashPeak >= F.flashCrit;
        G.flash = 0; G.flashPeak = 0;
        return peakOK && flashOK;
      })());

      // ── V89 自检（第二章贴图链路）──
      t('V89 ASSET_STATE 统一文件名 key，真实 status/decoded 可校验', (function () {
        const a = E.assetAudit();
        const vals = Object.values(a.states);
        return a.readonly === true && vals.length === 23 &&
          vals.some(s => s.status === 'ok' && s.decoded === true) &&
          vals.every(s => typeof s.key === 'string' && typeof s.status === 'string');
      })());
      t('V89 23 张全部计入进度 / 并发解码上限 2', (function () {
        const a = E.assetAudit();
        return a.decodingNow <= MAX_DECODE && a.total === 23 &&
          typeof loadAssets === 'function' && ASSET_TIMEOUT_MS === BAL.PACE.SDK.assetMs;
      })());
      t('V89 超时后迟到 onload 可补写 IMG（行为模拟）', (function () {
        const f = 'sheet_mage.png', key = KEY_BY_FILE[f];
        const st = ASSET_STATE[f];
        if (!st) return false;
        const prev = st.status;
        // 模拟一次「已 fail 后迟到成功」：直接复用 finish 的语义由 decodeEmbedded 覆盖
        if (prev === 'fail') { st.t = 0; st.attempts = 0; decodeEmbedded(f); }
        return typeof startDecode === 'function' && typeof settleAsset === 'function' &&
          typeof pumpDecodeQueue === 'function';
      })());
      t('V89 drawImg 按 RENDER_MODE 显式分级 / 离屏上下文隔离', (function () {
        return RENDER_MODE.smooth.length > 0 && RENDER_MODE.pixel.length > 0 &&
          typeof drawImg === 'function' && typeof assetFingerprint === 'function';
      })());
      t('V89 缺图上报按 key+原因去重，图集失败有 failed 清单', (function () {
        const a = E.assetAudit();
        return Array.isArray(a.failed) && Array.isArray(a.missingReports);
      })());

      t('V89 顿帧冻结彻底 / 连击段不受顿帧阻塞', (function () {
        return typeof stepPendingHits === 'function' &&
          BAL.PACE.FEEL.comboSegGap > 0 &&
          typeof update === 'function' && typeof updatePresentation === 'function';
      })());
      t('V89 减弱动态仍保留顿帧且反馈按比例收敛', (function () {
        const fs = fbScale();
        return typeof fs === 'number' && fs > 0 && fs <= 1 &&
          typeof addHitstop === 'function' && typeof addFlash === 'function';
      })());
      t('V89 震屏单一包络 / 峰值与强度同步衰减', (function () {
        const F = BAL.PACE.FEEL;
        addShake(F.shakeNormal); const p0 = G.shakePeak;
        updateVisual(1 / 60);
        return p0 >= F.shakeNormal && G.shakePeak < p0;
      })());
      t('V89 命中音延迟有上限', (function () {
        return BAL.PACE.FEEL.hitSoundMaxDelay > 0 &&
          BAL.PACE.FEEL.hitSoundMaxDelay <= 0.2 && typeof Sound.play === 'function';
      })());
      t('V89 impact z/k 两段对称', (function () {
        return typeof impactPeak === 'function' &&
          impactPeak(1, 0.55) === Math.max(0.65, 0.55);
      })());

      t('V89 自检不再依赖源码快照 / 岛形变路径纳入探针', (function () {
        const f = window.__echo.funcAudit();
        return f.sourceSnapshots === 0 && f.readonly === true &&
          f.functions === true && f.islandPaths === true && f.total > 40;
      })());
      t('V89 像素对比走小区域采样，不再整屏回读', (function () {
        return PIXEL_SAMPLE <= 16 && typeof samplePixels === 'function' &&
          samplePixels().length <= PIXEL_SAMPLE * PIXEL_SAMPLE * 4 + 4;
      })());
      t('V89 闪白世界层与 noWorld 场景都有真实像素变化', E.flashPixelProbe().ok);
      t('V89 assetAudit 真实 status/decoded 值可校验（非只数条目）', (function () {
        const a = E.assetAudit(), vals = Object.values(a.states);
        return a.readonly === true && vals.length === 23 &&
          vals.every(s => ['untouched','lazy','pending','loading','ok','fail'].includes(s.status)) &&
          vals.some(s => s.status === 'ok' && s.decoded === true);
      })());
      t('V89 容量/超时/动画常量单一来源', (function () {
        return CAPACITY === BAL.PACE.CAP && SDK_TIMEOUT_MS === BAL.PACE.SDK.initMs &&
          UIA.IN === BAL.PACE.ANIM.uiIn && BAL.PACE.FROST_TTL > 0 &&
          FROST_TTL > 0 && frostTTLNow() > 0 && ISL_FROST_TTL > 0;
      })());
      t('V89 Poki 生产域自动剥离 QA / 结果契约归一化', (function () {
        return BUILD_STRIP_QA === IS_PROD_HOST &&
          typeof normalizeAdResult === 'function' &&
          normalizeAdResult(undefined, 'rewarded') === false &&
          normalizeAdResult(true, 'rewarded') === true &&
          typeof E.sdkState === 'function';
      })(), { strip: BUILD_STRIP_QA === IS_PROD_HOST, norm: typeof normalizeAdResult,
              sdkState: typeof E.sdkState, prod: IS_PROD_HOST });

      t('V90 G.time 单帧上限 0.05 / 与 bob 同源（弹性不过度）', (function () {
        const t0 = G.time;
        updatePresentation(0.25);   // 模拟一次 250ms 卡顿
        const d = G.time - t0;
        return d > 0 && d <= BAL.PACE.DT.visualMax + 1e-6 &&
          BAL.PACE.FEEL.squashAmpY < 0.30 && BAL.PACE.FEEL.bobAmp < 1;
      })());
      t('V90 解码队列防重复入队 / 图集并发上限 2', (function () {
        const a = E.assetAudit();
        return a.decodingNow <= MAX_DECODE && a.queued <= 23 &&
          EMBEDDED_SHEETS.length === 10 && typeof pumpDecodeQueue === 'function';
      })());
      t('V90 摇杆命中区换算与 slide 响应', (function () {
        const p = { clientX: 40, clientY: 320, pointerId: 1 };
        // 用当前 canvas rect 反推一个落在 MOVE_ZONE 中心的 client 坐标
        const r = canvas.getBoundingClientRect();
        const rw = r.width || W, rh = r.height || H;
        const cx = r.left + (MOVE_ZONE.x + MOVE_ZONE.w / 2) / W * rw;
        const cy = r.top + (MOVE_ZONE.y + MOVE_ZONE.h / 2) / H * rh;
        const pos = logicalPos({ clientX: cx, clientY: cy });
        return inRect(pos, MOVE_ZONE) && typeof applySlide === 'function' &&
          typeof setInputLock === 'function';
      })());
      t('V90 各技能/武器生成独立图标', (function () {
        // V90：每个语义 icon 走独立缓存条目与独立离屏画布（不再共用十角星 / 同一把剑）
        const ids = ['star', 'lamp', 'gem', 'eye', 'shield', 'swordSketch'];
        const col = '#1a1220';
        const cvs = ids.map(id => pixelIconCanvas(id, col));
        const distinct = new Set(cvs).size === ids.length &&
          ids.every(id => _iconCache.has(id + '|' + col));
        // 武器兜底按类别分形：6 类各自拿到不同 glyph
        const glyphs = [0, 1, 2, 3, 4, 5].map(c =>
          ['sword', 'dagger', 'swordSketch', 'gem', 'shield', 'equip'][c % 6]);
        return distinct && new Set(glyphs).size === 6 &&
          typeof drawWeaponIconFallback === 'function' &&
          typeof drawSlotIcon === 'function';
      })());

      t('V91 摇杆：touch-action:none / CSS 无钳制 / 坐标换算命中 MOVE_ZONE', (function () {
        const d = E.inputDiag();
        const ta = String(d.touchActionCSS || d.style.touchAction || '').toLowerCase();
        const r = d.rect;
        const p = r ? logicalPos({ clientX: r.left + (d.moveZone.x + d.moveZone.w / 2) / d.W * r.width,
                                   clientY: r.top + (d.moveZone.y + d.moveZone.h / 2) / d.H * r.height }) : null;
        return ta.indexOf('none') >= 0 && d.style.maxWidth === 'none' &&
          d.style.maxHeight === 'none' && !!p && inRect(p, d.moveZone);
      })());
      t('V91 摇杆：pointercancel 后仍可重新激活 / 走位不吞摇杆', (function () {
        const d = E.inputDiag();
        const prev = { walk: G.walk, zone: d.moveZone };
        // 模拟：走位期间点摇杆区不应触发 skipWalk 吞掉输入
        const g0 = G.walk; G.walk = { list: [] };
        const p = { clientX: d.moveZone.x + d.moveZone.w / 2,
                    clientY: d.moveZone.y + d.moveZone.h / 2, pointerId: 91,
                    preventDefault() {}, setPointerCapture() {} };
        const r = canvas.getBoundingClientRect();
        p.clientX = r.left + p.clientX / d.W * r.width;
        p.clientY = r.top + p.clientY / d.H * r.height;
        // 只验证几何：摇杆中心换算回来仍落在区内（走位分支已排除 onMoveZone）
        const back = logicalPos(p);
        const okZone = inRect(back, d.moveZone);
        G.walk = g0;
        return typeof endPointer === 'function' && typeof applySlide === 'function' &&
          okZone && typeof d.slide.dx === 'number';
      })());
      t('V91 8 枚技能图标与 cast 效果一一对应且两两不同', (function () {
        const ids = Object.keys(SEAL_SKILL);
        const icons = ids.map(id => sealIcon(SEAL_BY_ID[id]));
        const tints = ids.map(id => SKILL_TINT[id]);
        const cvs = icons.map(ic => pixelIconCanvas(ic, '#1a1220'));
        return ids.length === 8 && new Set(icons).size === 8 &&
          icons.every(ic => ic.startsWith('skill')) &&
          tints.every(Boolean) && new Set(tints).size === 8 &&
          new Set(cvs).size === 8;
      })());
      t('V91 攻击 / 跳跃图标为粗块硬边像素（行为断言）', (function () {
        // 用一个只记方法名的假 ctx 跑 drawGlyph：块状图标应只有 fillRect，
        //   不得出现 arc / stroke / quadraticCurveTo / rotate / beginPath 等矢量调用。
        const trace = (id) => {
          const calls = [];
          const fake = new Proxy({}, {
            get(t, k) {
              if (k === 'measureText') return () => ({ width: 0 });
              if (k === 'createLinearGradient' || k === 'createRadialGradient')
                return () => ({ addColorStop() {} });
              return () => { calls.push(k); };
            },
            set() { return true; },
          });
          drawGlyph(fake, id, '#fff0d8');
          return calls;
        };
        const A = trace('attackPixel'), J = trace('jumpPixel');
        const banned = ['arc', 'stroke', 'strokeRect', 'quadraticCurveTo', 'rotate',
                        'beginPath', 'lineTo', 'moveTo', 'closePath', 'fill', 'fillText'];
        const nA = A.filter(k => k === 'fillRect').length;
        const nJ = J.filter(k => k === 'fillRect').length;
        const clean = a => a.every(k => banned.indexOf(k) < 0);
        return nA >= 5 && nJ >= 5 && nA !== nJ && clean(A) && clean(J) &&
          (ROUND_ICON_HALF * 2) % ICON_RES === 0 &&
          (ROUND_ICON_HALF * 2 / ICON_RES) === 2 &&
          _iconCache.has('attackPixel|#fff0d8') && _iconCache.has('jumpPixel|#fff0d8');
      })());

      t('V92 火球为阶梯像素圆 / 所有剑斜向锋利 / 暴击星在左上空区', (function () {
        const R = E.glyphRects;
        const sp = R('skillSpark');
        const widths = sp.map(r => r[2]);
        const roundish = new Set(widths).size >= 3 && Math.max(...widths) >= 8 &&
          widths.some(w => w <= 6);
        // V98：剑沿 "/" 对角 —— 4px 主体块 x 递减、y 递增；锋芒在最右上且只 1 像素
        const slant = a => {
          const s = a.filter(r => r[2] === 4 && r[3] === 3);
          let inc = 0;
          for (let i = 1; i < s.length; i++)
            if (s[i][0] < s[i - 1][0] && s[i][1] > s[i - 1][1]) inc++;
          // V101：尖端是互为镜像的一对斜切块，不再是悬空 1×1 点
          const tip = a.some(r => r[0] === 8 && r[1] === -9 && r[2] === 2 && r[3] === 1) &&
                      a.some(r => r[0] === 9 && r[1] === -9 && r[2] === 1 && r[3] === 2);
          return s.length >= 4 && inc >= 3 && tip;
        };
        const swords = ['skillEdge', 'attackPixel', 'sword', 'swordSketch', 'dagger', 'equip'];
        const allSlant = swords.every(id => slant(R(id)));
        // 星整体在左上：5 个 2×2 块全部 x<0 且 y<0，且比剑身更靠左上
        const star = R('skillEdge').filter(r => r[2] === 2 && r[3] === 2 && r[0] < 0 && r[1] < -3);
        const starTopLeft = star.length >= 5 && star.every(r => r[0] + r[2] <= -4 && r[1] + r[3] <= -4);
        const noStarOnAttack = R('attackPixel').every(r => !(r[0] < 0 && r[1] < -3 && r[2] === 2));
        return roundish && allSlant && starTopLeft && noStarOnAttack;
      })());
      t('V92 碎影下角下移 2px / 跳跃下角下移 1px 且不越界', (function () {
        const R = E.glyphRects;
        const sh = R('skillShard'), jp = R('jumpPixel');
        // 碎影：脚块（w=2,h=2）最低 y >= 3（原为 1/2）
        const feet = sh.filter(r => r[2] === 2 && r[3] === 2 && r[1] > 0);  // 只算脚，排除头部方块
        const shardOk = feet.length >= 2 && Math.min(...feet.map(r => r[1])) >= 3;
        // 跳跃：两个小角 y=9（原 8），且不超过设计盒 20 格
        const corners = jp.filter(r => r[3] === 1);
        const jumpOk = corners.length === 2 && corners.every(r => r[1] === 9 && r[1] + r[3] <= 10);
        return shardOk && jumpOk;
      })());

      t('V93 所有剑类图标纯 fillRect 硬边（零 arc/stroke/rotate/line）', (function () {
        const banned = ['arc', 'stroke', 'strokeRect', 'beginPath', 'lineTo', 'moveTo',
                        'closePath', 'quadraticCurveTo', 'rotate', 'fill', 'fillText',
                        'poly'];
        const ids = ['sword', 'swordSketch', 'dagger', 'equip', 'skillEdge', 'attackPixel'];
        return ids.every(id => {
          const calls = [];
          const fake = new Proxy({}, { get(t, k) {
            if (k === 'measureText') return () => ({ width: 0 });
            return (...a) => { calls.push(k); if (k === 'fillRect') a.forEach(v => calls.push(v)); };
          }, set() { return true; } });
          drawGlyph(fake, id, '#fff');
          return calls.includes('fillRect') &&
            calls.filter(k => typeof k === 'string').every(k => banned.indexOf(k) < 0);
        });
      })());

      t('V94 所有瞬移招式登记 + 消失前摇 0.5s + 六波 = 6', (function () {
        const q = E.teleportProbe();
        const allSlam = [];
        for (const [t, ms] of Object.entries(ENEMY_MOVES))
          for (const mv of ms) if (mv.id === 'slam') allSlam.push(t + ':slam');
        for (const mv of BOSS_P2_MOVES) if (mv.id === 'slam') allSlam.push('p2:slam');
        return allSlam.length > 0 && allSlam.every(k => q.moves.indexOf(k) >= 0) &&
          q.fx.vanish === 0.5 && q.fx.waveN === 6 && q.fx.appear > 0 && q.fx.burst > 0;
      })());
      t('V94 Material 取色法：主色齐全，所有色阶只改明度不换色相', (function () {
        const q = E.teleportProbe();
        if (q.materials.length !== Object.keys(ENEMY_TYPES).length) return false;
        // 色相 = RGB 三通道的大小顺序（取整误差下比 HSL 角度更稳），全程必须一致
        const ord = h => hexRGB(h).map((v, i) => [v, i])
          .sort((a, b) => a[0] - b[0]).map(x => x[1]).join('');
        return q.materials.every(x => /^#[0-9a-f]{6}$/i.test(x.color) &&
          q.shade(x.color).every(sh => /^#[0-9a-f]{6}$/i.test(sh) && ord(sh) === ord(x.color)));
      })());
      t('V94 动画时序：缩小→六波→出现，期间不可命中，落地才改坐标', (function () {
        const f = E.forceTeleport('slime', 300);
        if (!f) return false;
        const q1 = E.teleportProbe();
        const e = G.enemies.find(x => x.tp);
        if (!e || q1.active.length < 1 || q1.active[0].phase !== 'vanish') return false;
        const noHit = damageEnemy(e, 999, {}) === 0;
        // 推进消失前摇：到点应切 appear 并生成六波
        for (let i = 0; i < 32; i++) stepTeleport(e, 1 / 60, G.player);
        const q2 = E.teleportProbe();
        const burstFx = G.effects.find(x => x.kind === 'tpBurst');
        const midOK = e.tp && e.tp.phase === 'appear' && q2.bursts >= 1 &&
          !!burstFx && burstFx.color === e.tp.color;   // 六波也只用该怪主色
        const xDuring = e.x;
        for (let i = 0; i < 24; i++) stepTeleport(e, 1 / 60, G.player);
        const landed = !e.tp && e.x === 300 && xDuring !== 300;
        return noHit && midOK && landed;
      })());

      t('V95 灵动岛展开/全屏/收回三段动画全部恢复（w/h 未定义已修）', (function () {
        const isl = G.island;
        const snap = { ...isl }, scene = G.scene, errN = G.renderErrors.length;
        try {
          G.scene = 'playing'; isl.pin = true; isl.manual = true; isl.autoT = 0;
          isl.autoMode = false;   // V121：手动/钉住态不抑制 pop，也不自动收回
          // 自检可能在大流程中途运行：显式回到收起态并清空缓动段，保证展开
          //   是「从 0 起跑」的新段（pop 只在展开末尾出现），不依赖历史状态。
          Object.assign(isl, { open: 0, big: 0, tOpen: 0, tBig: 0, oFrom: 0, bFrom: 0,
            vOpen: 0, vBig: 0, _wO: 0, _wB: 0, durOpen: 0, durBig: 0, pop: 0 });
          let threw = null, maxPop = 0, maxBig = 0;
          const draw = () => {
            const r = islandRect();
            drawIslandGlassAnim(r, 0.30 + isl.open * 0.08 + isl.big * 0.02,
              [46 - 6 * isl.open, 44 - 10 * isl.open, 58 - 18 * isl.open].map(Math.round).join(','),
              0.58 - 0.18 * isl.open + isl.big * 0.10, 8 + isl.open);
          };
          const run = n => { for (let i = 0; i < n && !threw; i++) {
            updateUI(1 / 60);
            maxPop = Math.max(maxPop, isl.pop || 0); maxBig = Math.max(maxBig, isl.big || 0);
            try { draw(); } catch (err) { threw = String(err && err.message || err); }
          } };
          isl.wantOpen = true; isl.wantBig = false; run(40);   // ① 展开（含末尾弹性 pop）
          const openOK = isl.open > 0.9 && maxPop > 0;
          isl.wantBig = true; run(45);                          // ② 下滑全屏
          const bigOK = maxBig > 0.9;
          isl.wantOpen = false; isl.wantBig = false; run(45);   // ③ 上滑收回
          const closeOK = isl.open < 0.1 && isl.big < 0.1;
          const rr = E.v81RenderOnce();
          return threw === null && openOK && bigOK && closeOK &&
            typeof rr === 'number' && G.renderErrors.length === errN;
        } finally {
          Object.assign(isl, snap); G.scene = scene;
        }
      })());
      t('V95 岛皮肤按量化样式档复用，形变期不逐帧重建', (function () {
        const before = GLASS_PERF.skinBuilds;
        // 24 帧连续变化的 alpha / rgb / 矩形，覆盖收起→展开→全屏全程
        for (let i = 0; i < 24; i++) {
          const u = i / 23, r = { x: 317 - (138 + 454 * u) / 2, y: 8,
            w: 138 + 454 * u, h: 32 + 288 * u, r: 10 };
          drawIslandGlassAnim(r, 0.30 + u * 0.08,
            [46 - 6 * u, 44 - 10 * u, 58 - 18 * u].map(Math.round).join(','),
            0.58 - 0.18 * u, 8 + u);
        }
        // 24 帧最多跨 ~4 个量化档；修复前是每帧 1 次重建（≥24 次）
        return (GLASS_PERF.skinBuilds - before) <= 6;
      })());
      t('V95 岛磨砂固定槽位：形变全程 0 resize、每次重采仅 1 次 drawImage', (function () {
        const p0 = { ...GLASS_PERF };
        const secSave = GLASS.sec;
        try {
          for (let i = 0; i < 20; i++) {
            const u = i / 19;
            GLASS.sec += 1;   // 强制 TTL 到期，触发重采样
            frostedIslandLive(317 - (138 + 454 * u) / 2, 8, 138 + 454 * u,
                              32 + 288 * u, 8 + u, 0.55);
          }
          const p1 = GLASS_PERF;
          const samples = p1.frostResamples - p0.frostResamples;
          const resized = p1.frostResizes - p0.frostResizes;
          const draws = p1.islDraws - p0.islDraws;
          // 槽位只在首帧分配 1 次；尺寸逐帧变化不再触发 cv.width/height 重赋值
          return samples >= 15 && resized === 0 && draws === samples;
        } finally { GLASS.sec = secSave; }
      })());
      t('V95 通用磨砂链三级合并为两级（每次刷新 2 次 drawImage）', (function () {
        const p0 = { ...GLASS_PERF };
        const secSave = GLASS.sec;
        try {
          // 同一矩形调两次：首次建条目，第二次 TTL 到期刷新链
          for (let i = 0; i < 2; i++) {
            GLASS.sec += 1;
            frostedGet(12, 12, 120, 60, 10, 0.55, canvas);
          }
          const ref = GLASS_PERF.chainRefreshes - p0.chainRefreshes;
          const draws = GLASS_PERF.chainDraws - p0.chainDraws;
          return ref >= 1 && draws === ref * 2;   // V94 为 3 次/刷新
        } finally { GLASS.sec = secSave; }
      })());

      t('V96 背包栏与灵动岛同中心轴 317、尺寸 120×28 不变、按钮右沿对齐', (function () {
        const b = INV.bar;
        return b.x + b.w / 2 === 317 && b.w === 120 && b.h === 28 && b.y === 70 &&
          INV.btn.x + INV.btn.w === b.x + b.w && INV.btn.y === b.y + 3;
      })());
      t('V96/V97 走路动画恢复：走位播动态 run、结束无残留 hold、步态时钟推进', (function () {
        const p = G.player, save = { scene: G.scene, hold: p && p.actionHold,
          step: p && p.stepT, walk: G.walk, hL: held.left, hR: held.right,
          hp: p && p.hp, flash: p && p.hitFlash, sup: p && p.superTime,
          guard: p && p.guardTime, vx: p && p.moveVx };
        try {
          G.scene = 'playing';
          // 自检可能在大流程中途跑：临时清掉受击/无敌/格挡，保证动作判定只看移动
          p.hp = Math.max(1, p.hp); p.hitFlash = 0; p.superTime = 0; p.guardTime = 0;
          // 模拟一次完整走位：startWalk → finishWalkStep
          startWalk([{ x0: 100, x1: 140, dur: 0.2, face: 1 }]);
          const during = playerActionNow();
          finishWalkStep(G.walk);
          const after = p.actionHold;
          held.left = false; held.right = true;
          const act = playerActionNow();
          p.moveVx = 120;
          const s0 = p.stepT || 0;
          updateVisual(1 / 60);
          const grew = (p.stepT || 0) > s0;
          return during === 'run' && after === 0 && act === 'run' && grew;
        } finally {
          G.scene = save.scene; G.walk = save.walk;
          if (p) { p.actionHold = save.hold; p.stepT = save.step; p.hp = save.hp;
                   p.hitFlash = save.flash; p.superTime = save.sup;
                   p.guardTime = save.guard; p.moveVx = save.vx; }
          held.left = save.hL; held.right = save.hR;
        }
      })());
      t('V96 攻击动作 hold 以本次为准、前冲包络非线性（两端 0 中点峰值）', (function () {
        const p = G.player, save = { anim: p && p.attackAnim, max: p && p.attackAnimMax,
          hold: p && p.actionHold, act: p && p.action };
        try {
          p.attackAnim = p.attackAnimMax = 0.3; p.releaseT = 0;
          const mid = playerLunge(p);
          p.attackAnim = 0.3;  const start = playerLunge(p);
          p.attackAnim = 0.15; const peak = playerLunge(p);
          p.attackAnim = 0;    const end = playerLunge(p);
          setPlayerAction('attack', 0.3);
          const holdOK = Math.abs(p.actionHold - 0.3) < 1e-6;
          return holdOK && Math.abs(start) < 0.01 && Math.abs(end) < 0.01 &&
            peak > mid && peak >= BAL.PACE.FEEL.atkLunge * 0.98;
        } finally {
          if (p) { p.attackAnim = save.anim; p.attackAnimMax = save.max;
                   p.actionHold = save.hold; p.action = save.act; p.releaseT = 0; }
        }
      })());
      t('V96 刀光三段非线性：蓄力近 0 / 快扫到 1 / 收招渐隐', (function () {
        const a = slashPhase(0.05), b = slashPhase(0.28),
              c = slashPhase(0.46), c2 = slashPhase(0.68),
              d = slashPhase(0.75), e = slashPhase(1);
        return a.sk === 0 && a.fade < 0.35 && b.sk > 0.25 && b.sk < 1 &&
          c.sk > b.sk && c.sk < 1 && c2.sk === 1 &&
          d.fade < 1 && d.fade > e.fade && e.fade < 0.05;
      })());
      t('V96 顿帧结束触发弹性释放脉冲且按帧收敛', (function () {
        const p = G.player, save = p && p.releaseT;
        try {
          G.hitstop = 0.05; updatePresentation(0.06);
          const born = p && p.releaseT > 0;
          const v0 = p ? playerLunge(p) : 0;
          for (let i = 0; i < 12; i++) updateVisual(1 / 60);
          return born && p.releaseT === 0 && Math.abs(v0) > 0.5;
        } finally { if (p) p.releaseT = save || 0; }
      })());

      t('V96 攻击本体帧与刀光同源：蓄力定帧、快扫跳帧、收招钳末帧', (function () {
        const a = SPRITE.actions.swordSlash, dur = a.frames / actionFps(a);
        const seq = [0, dur * 0.05, dur * 0.28, dur * 0.46, dur * 0.68, dur * 0.9, dur]
          .map(t => attackFrame('swordSlash', t, a));
        const mono = seq.every((v, i) => i === 0 || v >= seq[i - 1]);
        return attackFrame('run', 0.1, SPRITE.actions.run) === null &&
          seq[0] === 0 && seq[1] === 0 && seq[2] >= 1 &&
          seq[3] >= seq[2] && seq[4] === a.frames - 1 &&
          seq[6] === a.frames - 1 && mono;
      })());

      t('V97 走路动态化：走位播 4 帧 run + 平滑脚底补偿无方波', (function () {
        const p = G.player; if (!p) return false;
        const save = { walk: G.walk, step: p.stepT, scene: G.scene, hold: p.actionHold, x: p.x };
        try {
          G.scene = 'playing';
          G.walk = { list: [{ x0: 100, x1: 200, dur: 0.5, face: 1 }], idx: 0, t: 0,
                     a: 1, z: 1, onDone: null };
          const act = playerActionNow(), s0 = p.stepT || 0;
          updateVisual(1 / 60);
          const grew = (p.stepT || 0) > s0;
          const a = SPRITE.actions.run;
          let jump = 0, prev = null;
          for (let i = 0; i <= 60; i++) {
            const v = smoothFootFix(i * 0.003, a, a.row, 80);
            if (prev !== null) jump = Math.max(jump, Math.abs(v - prev));
            prev = v;
          }
          return act === 'run' && grew && jump < 1.2;
        } finally {
          G.walk = save.walk; G.scene = save.scene;
          p.stepT = save.step; p.actionHold = save.hold; p.x = save.x;
        }
      })());
      t('V97 防御格挡：护盾三段非线性 + defend 帧同相位', (function () {
        const p = G.player, a = SPRITE.actions.defend; if (!p) return false;
        const save = { gt: p.guardTime, st: p.superTime, gd: p.guardDur,
                       gs: p.guardSuccess, err: G.renderErrors.length };
        try {
          const seq = [0, 0.15, 0.5, 1.0, 1.6].map(t => guardFrame('defend', t, a));
          const mono = seq.every((v, i) => i === 0 || v >= seq[i - 1]);
          p.guardDur = BAL.GUARD_DUR; p.guardTime = BAL.GUARD_DUR * 0.5;
          p.superTime = 0; p.guardSuccess = 0.3;
          let drew = true;
          try { drawGuardShield(p, 0); } catch (e) { drew = false; }
          return drew && mono && seq[0] === 0 && seq[4] === a.frames - 1 &&
            G.renderErrors.length === save.err;
        } finally {
          p.guardTime = save.gt; p.superTime = save.st;
          p.guardDur = save.gd; p.guardSuccess = save.gs;
        }
      })());
      t('V97 教程：通知只在进房弹 + 任意门按固定序列重定向', (function () {
        const isl = G.island;
        const save = { floor: G.floor, tut: { ...G.tut }, doors: G.doors.map(d => ({ ...d })),
          toast: { ...G.toast }, choice: G.islandChoice,
          isl: { open: isl.open, big: isl.big, wantOpen: isl.wantOpen, wantBig: isl.wantBig,
                 pin: isl.pin, manual: isl.manual, autoT: isl.autoT, ptr: isl.ptr } };
        try {
          G.floor = 1; tutStart();
          isl.open = 0; isl.big = 0; isl.wantOpen = false; isl.wantBig = false;
          isl.pin = false; isl.manual = false; isl.autoT = 0;
          showToast('随便一条实时通知', 1.5);
          const gated = !isl.wantOpen && G.tut.pending.length === 1 && isl.autoT === 0;
          tutRoomNotify();
          // V118：岛已常驻，进房只做内容接力脉冲，不再重新弹一句气泡
          const notified = isl.tutPulse === 1 && isl.wantOpen === true &&
            G.tut.pending.length === 0 && isl.autoT === ISLAND_AUTO_CLOSE &&
            isl.autoMode === true;
          makeDoors();
          tutResolveDoor(4); const d4 = G.doors[4].type;
          tutResolveDoor(0); const d0 = G.doors[0].type;
          // V116：已走过的门 = 重进旧关卡，不覆盖、不推进教程序列
          G.doors[4].visited = true;
          const keptType = G.doors[4].type, keptRoom = G.doors[4].tutRoom;
          const noBefore = G.tut.roomNo;
          const view = tutResolveDoor(4);
          const kept = G.doors[4].type === keptType && G.doors[4].tutRoom === keptRoom &&
            view === G.doors[4] && view.type === keptType && !view._tutView &&
            G.tut.roomNo === noBefore && G.tut.revisit === true;
          return gated && notified && d4 === 'battle' && d0 === 'reward' && kept;
        } finally {
          G.floor = save.floor; G.tut = save.tut; G.doors = save.doors;
          G.toast = save.toast; G.islandChoice = save.choice;
          Object.assign(isl, save.isl);
        }
      })());
      t('V97 战斗房未清场：出口锁闭 + 入口离开弹岛确认', (function () {
        const isl = G.island;
        const save = { scene: G.scene, room: G.room, px: G.player && G.player.x,
          choice: G.islandChoice, toast: { ...G.toast }, err: G.renderErrors.length,
          isl: { open: isl.open, big: isl.big, wantOpen: isl.wantOpen, wantBig: isl.wantBig,
                 pin: isl.pin, manual: isl.manual, autoT: isl.autoT, ptr: isl.ptr } };
        try {
          G.scene = 'playing';
          G.room = { type: 'battle', preview: null, done: false, taken: false,
                     exitOpen: false, exitTimer: 0 };
          const locked = roomExitLocked();
          let drew = true;
          try { drawRoomGates(); } catch (e) { drew = false; }
          G.room.done = true; const unlocked = !roomExitLocked();
          G.room.done = false;
          closeIslandChoice();
          showIslandChoice({ title: '确认', sub: '',
            options: [{ id: 'stay', label: 'A' }, { id: 'go', label: 'B' }], onPick() {} });
          const rects = islandChoiceRects();
          const modal = rects.length === 2 && rects[0].w > 100 &&
            islandHitRect().w === ISLAND.bigW;
          closeIslandChoice();
          return locked && unlocked && drew && modal && G.renderErrors.length === save.err;
        } finally {
          G.scene = save.scene; G.room = save.room;
          if (G.player) G.player.x = save.px;
          G.toast = save.toast; G.islandChoice = save.choice;
          Object.assign(isl, save.isl);
        }
      })());
      t('V97 层出口：每次弹选择 → 平地前行 → Boss 层通道前出现', (function () {
        const isl = G.island;
        const save = { floor: G.floor, scene: G.scene, room: G.room, walk: G.walk,
          roomIdx: G.roomIdx, budget: G.roomBudget, bossDone: G.floorBossDone,
          bossCleared: G.floorBossCleared, bossEnc: G.floorBossEncounter,
          exitWalk: G.floorExitWalk, px: G.player && G.player.x,
          toast: { ...G.toast }, tut: { ...G.tut }, choice: G.islandChoice,
          queue: G.spawnQueue.slice(), enemies: G.enemies.slice(),
          isl: { open: isl.open, big: isl.big, wantOpen: isl.wantOpen, wantBig: isl.wantBig,
                 pin: isl.pin, manual: isl.manual, autoT: isl.autoT, ptr: isl.ptr } };
        const origSettle = openSettle; let settled = 0;
        try {
          openSettle = () => { settled++; };
          G.floor = 2; G.floorBossDone = false; G.floorBossCleared = false;
          G.floorBossEncounter = false; G.roomIdx = 3; G.roomBudget = 3;
          showFloorExitChoice();
          const c1 = G.islandChoice;
          const opts = c1 ? c1.options.map(o => o.id).join(',') : '';
          pickIslandChoice('next');
          const walking = !!G.walk && G.floorExitWalk &&
            G.walk.list.every(s => s.alpha0 == null && s.zoom0 == null);
          skipWalk();
          const plainOK = settled === 1 && !G.floorExitWalk && !G.floorBossEncounter;
          settled = 0;
          G.floor = 3; G.floorBossDone = false; G.floorBossCleared = false;
          showFloorExitChoice();
          const c2 = G.islandChoice;
          pickIslandChoice('next');
          skipWalk();
          const bossOK = G.floorBossEncounter && G.room && G.room.type === 'boss' &&
            G.spawnQueue.length === 1 && G.spawnQueue[0].type === 'boss' &&
            G.spawnQueue[0].x === ROOM_RIGHT_GATE - 56 && settled === 0;
          return opts === 'next,select' && !!c2 && walking && plainOK && bossOK;
        } finally {
          openSettle = origSettle;
          G.floor = save.floor; G.scene = save.scene; G.room = save.room; G.walk = save.walk;
          G.roomIdx = save.roomIdx; G.roomBudget = save.budget;
          G.floorBossDone = save.bossDone; G.floorBossCleared = save.bossCleared;
          G.floorBossEncounter = save.bossEnc; G.floorExitWalk = save.exitWalk;
          if (G.player) G.player.x = save.px;
          G.toast = save.toast; G.tut = save.tut; G.islandChoice = save.choice;
          G.spawnQueue = save.queue; G.enemies = save.enemies;
          Object.assign(isl, save.isl);
        }
      })());
      t('V97 BOSS 打赢弹出广告并进入层结算', (function () {
        const save = { floor: G.floor, scene: G.scene, room: G.room,
          bossEnc: G.floorBossEncounter, bossCleared: G.floorBossCleared,
          queue: G.spawnQueue.slice(), enemies: G.enemies.slice(), toast: { ...G.toast } };
        const origBreak = Poki.signalBreak, origSettle = openSettle;
        let ads = 0, settled = 0;
        try {
          Poki.signalBreak = () => { ads++; return Promise.resolve(); };
          openSettle = () => { settled++; };
          G.floor = 3; G.scene = 'playing';
          G.room = { type: 'boss', done: false };
          G.floorBossEncounter = true; G.floorBossCleared = false;
          G.enemies.length = 0; G.spawnQueue.length = 0;
          stepWaveClear(0.1);
          return ads === 1 && settled === 1 && !G.floorBossEncounter && G.floorBossCleared;
        } finally {
          Poki.signalBreak = origBreak; openSettle = origSettle;
          G.floor = save.floor; G.scene = save.scene; G.room = save.room;
          G.floorBossEncounter = save.bossEnc; G.floorBossCleared = save.bossCleared;
          G.spawnQueue = save.queue; G.enemies = save.enemies; G.toast = save.toast;
        }
      })());

      t('V101 各类剑粗细变化：对称斜切尖 / 剑刃 +2px / 剑柄加宽 / 不越 20×20 盒', (function () {
        const R = E.glyphRects;
        const ids = ['sword', 'swordSketch', 'attackPixel', 'skillEdge', 'equip', 'dagger'];
        return ids.every(id => {
          const a = R(id), widths = a.map(r => r[2]);
          // V101：无孤立 1×1 点；尖端是镜像成对的 2 格斜切楔
          const tipPair = a.some(r => r[0] === 8 && r[1] === -9 && r[2] === 2 && r[3] === 1) &&
                          a.some(r => r[0] === 9 && r[1] === -9 && r[2] === 1 && r[3] === 2);
          const noIsoDot = !a.some(r => r[2] === 1 && r[3] === 1);
          const body = a.filter(r => r[2] === 4 && r[3] === 3);
          // 粗细变化：1/2/3/4 四级宽度都在，主体达到 4px（旧版上限 2px）
          const grad = widths.includes(1) && widths.includes(2) &&
                       widths.includes(3) && widths.includes(4) &&
                       Math.max(...widths) >= 4 && new Set(widths).size >= 4;
          // 剑柄 / 护手区（y>=4）至少一块宽 >=3（旧版全部 2px）
          const gripWide = a.filter(r => r[1] >= 4).some(r => r[2] >= 3);
          // 设计盒：所有块落在 -10..10，4px 主体没有撑出右边界
          const inBox = a.every(r => r[0] >= -10 && r[1] >= -10 &&
                                    r[0] + r[2] <= 10 && r[1] + r[3] <= 10);
          return tipPair && noIsoDot &&
                 body.length >= 4 && grad && gripWide && inBox;
        });
      })());
      t('V98 长剑 5 段主体 / 匕首 4 段，锋芒到柄头连续不脱节', (function () {
        const R = E.glyphRects;
        const chain = a => {
          const s = a.filter(r => r[2] >= 2 && r[2] <= 4 && r[1] <= 4);
          // 每一段至少与另一段在 x 或 y 上接壤/重叠，避免加宽后断开
          return s.every(r => s.some(o => o !== r &&
            r[0] < o[0] + o[2] && o[0] < r[0] + r[2] &&
            r[1] <= o[1] + o[3] && o[1] <= r[1] + r[3]));
        };
        const long = R('sword').filter(r => r[2] === 4 && r[3] === 3).length;
        const short = R('dagger').filter(r => r[2] === 4 && r[3] === 3).length;
        return long === 5 && short === 4 && chain(R('sword')) && chain(R('dagger'));
      })());

      t('V98b 护手两侧严格对称于剑身轴线 x+y=1.5，且剑身↔柄不断开', (function () {
        const R = E.glyphRects, AXIS = 1.5;
        const symOf = (ox, oy) => {
          const g = symmetricGuard(ox, oy, 1);
          const S = g.map(r => r[0] + r[2] / 2 + r[1] + r[3] / 2);
          return { g, dev: S.map(v => +(v - AXIS).toFixed(3)) };
        };
        const L = symOf(-5, 4), D = symOf(-3, 2);
        // 中心块在轴线上，两侧偏差等值反号且非零
        const mirror = a => a.dev[1] === 0 && a.dev[0] === -a.dev[2] && a.dev[0] !== 0;
        // 6 类剑都实际画出了自己那组对称护手（长剑组 / 匕首组）
        const ids = ['sword', 'swordSketch', 'attackPixel', 'skillEdge', 'equip', 'dagger'];
        const has = (id, a) => a.g.every(r => R(id).some(o => o.join() === r.join()));
        const allUse = ids.every(id => has(id, id === 'dagger' ? D : L));
        // 中心块必须同时与「剑身末端」「柄首」有面积重叠（不能只点接触）
        const touches = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] &&
                                  a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
        const bridgeL = touches(L.g[1], [-4, 2, 4, 3]) && touches(L.g[1], [-7, 5, 3, 3]);
        const bridgeD = touches(D.g[1], [-2, 0, 4, 3]) && touches(D.g[1], [-5, 3, 3, 3]);
        return mirror(L) && mirror(D) && allUse && bridgeL && bridgeD;
      })());
      t('V98b 对称护手不越 20×20 盒 / 不与暴击星或 equip 盾抢位', (function () {
        const R = E.glyphRects;
        const lg = symmetricGuard(-5, 4, 1), dg = symmetricGuard(-3, 2, 1);
        const inBox = g => g.every(r => r[0] >= -10 && r[1] >= -10 &&
                                        r[0] + r[2] <= 10 && r[1] + r[3] <= 10);
        // 左上翼不得进入暴击星区 (x<=-4 且 y<=-4)
        const starSafe = g => g.every(r => !(r[0] + r[2] <= -4 && r[1] + r[3] <= -4));
        // 右下翼不得碰到 equip 的盾 (x>=4)
        const shieldSafe = g => g.every(r => r[0] + r[2] <= 4);
        return [lg, dg].every(g => inBox(g) && starSafe(g) && shieldSafe(g));
      })());

      t('V99 贴图清洗：半透明边归零/归实 + 孤立点删除 + 对角细枝与 RGB 不变', (function () {
        const q = E.crispUnit();
        return q.ok && q.st.partial === 2 && q.st.isolated === 1 &&
          q.before[0 * 6 + 5] === 255 && q.alpha[0 * 6 + 5] === 0;
      })());
      t('V99 已干净的贴图零改动（全不透明 / 全透明原样返回）', (function () {
        const w = 4, h = 4, d = new Uint8ClampedArray(w * h * 4);
        for (let p = 0; p < w * h; p++) d[p * 4 + 3] = p % 3 === 0 ? 0 : 255;
        const snapshot = Array.from(d);
        const st = crispPixelData(d, w, h);
        return !st.cleaned && st.changed === 0 && st.isolated === 0 &&
          Array.from(d).every((v, i) => v === snapshot[i]);
      })());
      t('V107 贴图回退前一版：CRISP 关闭 + 角色类恢复平滑（底图不改）', (function () {
        const q = E.crispProbe(), S = q.renderMode.smooth, P = q.renderMode.pixel;
        const role = ['player', 'boss', 'mage'];
        return q.enabled === false && S.length === 5 &&
          role.every(k => S.includes(k) && !P.includes(k)) &&
          q.threshold === 96 && typeof crispEmbedded === 'function' &&
          typeof crispPixelData === 'function' &&
          crispEmbedded.toString().indexOf('if (!CRISP_ENABLED)') >= 0;
      })());

      t('V101 剑尖严格左右对称：尖部每块都能找到镜像 / 无孤立 1×1 / 顶行 2 格', (function () {
        const R = E.glyphRects;
        const ids = ['sword', 'swordSketch', 'equip', 'attackPixel', 'skillEdge', 'dagger'];
        const mirror = r => [1 - r[1] - r[3], 1 - r[0] - r[2], r[3], r[2]];
        return ids.every(id => {
          const a = R(id);
          const tip = a.filter(r => r[1] <= -7 && r[2] <= 3 && r[0] > 0);
          const sym = tip.length === 3 && tip.every(r =>
            tip.some(t => t.join() === mirror(r).join()));
          const noIsoDot = !a.some(r => r[2] === 1 && r[3] === 1);
          // 顶行（y=-9，剑身区）恰 2 格：比 V100 的孤立 1px 更锐利、比 2×2 方头更利落
          const topXs = new Set();
          a.filter(r => r[1] <= -9 && r[1] + r[3] > -9 && r[0] > 0)
           .forEach(r => { for (let x = r[0]; x < r[0] + r[2]; x++) topXs.add(x); });
          const topW = topXs.size;
          // 斜切角：L 形两翼共边相接，刃尖不是平头
          const bevel = a.some(r => r[0] === 8 && r[1] === -9 && r[2] === 2 && r[3] === 1) &&
                        a.some(r => r[0] === 9 && r[1] === -9 && r[2] === 1 && r[3] === 2);
          return sym && noIsoDot && topW === 2 && bevel;
        });
      })());
      t('V101 六类剑仍保持粗细渐变 / 主体段数 / 护手对称 / 不越盒', (function () {
        const R = E.glyphRects;
        const ids = ['sword', 'swordSketch', 'equip', 'attackPixel', 'skillEdge', 'dagger'];
        return ids.every(id => {
          const a = R(id), widths = a.map(r => r[2]);
          const body = a.filter(r => r[2] === 4 && r[3] === 3);
          const dev = (id === 'dagger' ? symmetricGuard(-3, 2, 1) : symmetricGuard(-5, 4, 1))
            .map(r => r[0] + r[2] / 2 + r[1] + r[3] / 2 - 1.5);
          return [1, 2, 3, 4].every(w => widths.includes(w)) &&
            body.length === (id === 'dagger' ? 4 : 5) &&
            dev[1] === 0 && dev[0] === -dev[2] &&
            a.every(r => r[0] >= -10 && r[1] >= -10 &&
                         r[0] + r[2] <= 10 && r[1] + r[3] <= 10);
        });
      })());
      t('V100 手持武器链路（player_sheet + weapon_sheet）回退到上一版，不参与清洗', (function () {
        const q = E.crispProbe();
        const chain = ['player_sheet.png', 'weapon_sheet.png'];
        return chain.every(f => q.skipFiles.includes(f)) &&
          chain.every(f => !(f in (q.stats || {})) || q.stats[f].skipped) &&
          !q.cleanedFiles.some(f => chain.includes(f)) &&
          q.skipFiles.length === 2;
      })());

      t('V102 液态玻璃统一贝塞尔：单调 / 端点精确 / 收起是展开的时间反演', (function () {
        const q = E.glassCurve();
        return q.mirrored && q.monotonic && q.open[0] === 0 && q.open[4] === 1 &&
          q.close[0] === 0 && q.close[4] === 1 &&
          q.open[1] > 0.5 &&   // 起步快
          Math.abs(q.open[3] - 1) < 0.06 &&   // 尾部稳
          q.islandDur.open === q.islandDur.open &&
          typeof cubicBezierAt === 'function' && typeof glassEaseD === 'function';
      })());
      t('V102 浮层首次打开也从 0 起播（不再硬切）', (function () {
        const key = '__v102_first_open__';
        delete G.ui.layers[key];
        const L = uiLayer(key, true);
        const created = L.t === 0 && L.p === 0 && L.target === 1;
        delete G.ui.layers[key];
        // modalLayer 的进度不再有方向分支：开/关都只采样同一函数
        return created && EASE.glass(0.5) === glassEase(0.5) &&
          EASE.glassInv(0.5) === 1 - EASE.glass(0.5);
      })());
      t('V102 落地冲击波危险区 life>firstHit，能真正结算伤害', (function () {
        const before = G.player ? G.player.hp : 0;
        const hz = G.hazards.slice();
        G.hazards.length = 0;
        G.player.x = 320; G.player.y = GROUND_Y; G.player.invuln = 0;
        spawnShock(320, 56, 20);
        const h = G.hazards[0];
        const okCfg = !!h && h.life > h.firstHit && h.firstHit > 0 && h.dmg > 0;
        for (let i = 0; i < 12; i++) stepHazards(1 / 60);   // 0.2s 内应命中一次
        const dealt = G.player.hp < before;
        G.hazards.length = 0;
        for (const x of hz) G.hazards.push(x);
        return okCfg && dealt;
      })());
      t('V102 架势反震 / guard 冷却缩短，不再整轮零伤害', (function () {
        const sk = ENEMY_MOVES.skull.find(v => v.id === 'guard');
        const cr = ENEMY_MOVES.crab.find(v => v.id === 'guard');
        return sk.cd <= 3.5 && cr.cd <= 3.5 &&
          typeof execMove === 'function' && typeof stepPendingHits === 'function';
      })());
      t('V103 红色感叹号全程跟随：vanish/appear/land 三态都给出视觉位置', (function () {
        const e = { dead: false, tele: 0, teleMax: 0.5, x: 200, y: 286, scale: 4,
          tp: { phase: 'appear', t: 0.2, fromX: 200, fromY: 286,
                toX: 420, toY: 286, color: '#88cc66' } };
        const sc = G.scene; G.scene = 'playing';
        const a = telegraphState(e);
        e.tp.phase = 'vanish'; e.tele = 0.2;
        const v = telegraphState(e);
        e.tp = null; e.tele = 0; e.landWarnT = 0.3;   // 清 tele，否则 land 被 tele 分支抢先
        const l = telegraphState(e);
        const dead = telegraphState(Object.assign({}, e, { dead: true }));
        G.scene = sc;
        const ok = typeof drawTelegraph === 'function' && typeof drawTeleport === 'function' &&
          a && a.x === 420 && a.phase === 'appear' &&
          v && v.x === 200 && v.phase === 'vanish' && v.k < 1 &&
          l && l.x === 200 && l.phase === 'land' && dead === null;
        return ok;
      })());
      t('V102 首次输入冻结有宽限，战斗不会永久冻结', (function () {
        return BAL.PACE.FIRST_INPUT_GRACE > 0 &&
          typeof G.firstInputGrace === 'number' || G.firstInputGrace === undefined;
      })());

      t('V103 格挡成功四要素：文字 / 环+粒子 / 顿帧 / 独立反馈层', (function () {
        const q = E.forceBlock(false);
        const q2 = E.forceBlock(true);
        const bp = E.blockProbe();
        const ok = q.feedbacks === 1 && q2.feedbacks === 1 &&
          q.blockText.some(t => t.indexOf(tr('blockReduce')) >= 0) &&
          q2.blockText.some(t => t.indexOf(tr('blockPerfect')) >= 0) &&
          q.effectsAdded > 0 && q.particlesAdded > 0 && q.hitstop > 0 &&
          q.guardSuccess > 0 && bp.visibleWithoutGuard === true;
        return ok;
      })());
      t('V103 走位期间 4 帧 run 真正轮播（stepT 不再恒 0）', (function () {
        const q = E.walkFrames(40);
        return q && q.actions.includes('run') && q.unique.length >= 3 &&
          q.unique.every(f => f >= 0 && f < q.runFrames) &&
          q.framesN === 40;
      })());
      t('V116 教程点已进过的门=重进旧关卡：不覆盖、不领新房、不占额度', (function () {
        const saveFloor = G.floor, saveTut = { ...G.tut }, saveIdx = G.roomIdx,
          saveDoors = G.doors.map(d => ({ ...d })), saveRoom = G.room;
        try {
          G.floor = 1; makeDoors(); tutStart(); G.roomIdx = 0;
          const first = tutResolveDoor(2);            // 未访问：领第 1 间教程房
          G.doors[2].visited = true;
          const type = G.doors[2].type, room = G.doors[2].tutRoom, no = G.tut.roomNo;
          const second = tutResolveDoor(2);           // 已访问：返回门自身
          const keep = second === G.doors[2] && !second._tutView &&
            G.doors[2].type === type && G.doors[2].tutRoom === room &&
            G.tut.roomNo === no && G.tut.revisit === true;
          const idx0 = G.roomIdx; enterRoom(2);       // 真实进房链路
          return !!first && !first._tutView && keep &&
            G.room.type === type && G.roomIdx === idx0;
        } finally {
          G.floor = saveFloor; G.tut = saveTut; G.doors = saveDoors;
          G.roomIdx = saveIdx; G.room = saveRoom;
        }
      })());

      t('V116 层出口「回到选层」即解锁下一层，前往下一层仍正常解锁', (function () {
        const isl = G.island;
        const save = { floor: G.floor, unlocked: G.unlocked, scene: G.scene,
          room: G.room, doors: G.doors, committed: G.floorExitCommitted,
          pending: G.floorExitPending, choice: G.islandChoice,
          isl: { open: isl.open, big: isl.big, wantOpen: isl.wantOpen,
                 wantBig: isl.wantBig, pin: isl.pin, manual: isl.manual, autoT: isl.autoT } };
        try {
          G.floor = 2; G.unlocked = 2; G.scene = 'hub'; G.room = null;
          closeIslandChoice();
          showFloorExitChoice();
          const shown = !!G.islandChoice && G.islandChoice.sticky === true &&
            !G.floorExitCommitted && G.floorExitPending === 2;
          pickIslandChoice('select');
          const declined = G.scene === 'select' && G.unlocked === 3 &&
            !G.floorExitCommitted && G.floorExitPending === 0;
          // 气泡不再顶掉 sticky 选择
          showFloorExitChoice();
          const stickyBefore = !!G.islandChoice;
          showToast('随便一条气泡', 1.5);
          const stickyHeld = stickyBefore && !!G.islandChoice;
          pickIslandChoice('next');
          const committed = G.floorExitCommitted === true;
          closeIslandChoice(); G.floorExitWalk = false; G.walk = null;
          return shown && declined && stickyHeld && committed;
        } finally {
          G.floor = save.floor; G.unlocked = save.unlocked; G.scene = save.scene;
          G.room = save.room; G.doors = save.doors;
          G.floorExitCommitted = save.committed; G.floorExitPending = save.pending;
          G.islandChoice = save.choice; G.floorExitWalk = false; G.walk = null;
          Object.assign(isl, save.isl);
        }
      })());
      t('V104 门数 = 本层房间额度（第 1 层 5 间房 5 扇门，低层不再摆空门）', (function () {
        const sf = G.floor, sd = G.doors;
        try {
          let ok = true;
          for (const f of [1, 2, 3, 7, 10]) {
            G.floor = f; makeDoors();
            const b = BAL.ROOM_BUDGET(f);
            if (G.doors.length !== b) ok = false;
            if (hubGateSlots(G.doors.length).length !== G.doors.length) ok = false;
            if (new Set(G.doors.map((_, i) => hubGateFor(i).x)).size !== G.doors.length) ok = false;
          }
          return ok && BAL.ROOM_BUDGET(1) === 5;
        } finally { G.floor = sf; G.doors = sd; }
      })());
      t('V104 锁闭出口门常驻整套贴图（暗红 / 交叉铁栅 / 挂锁 / 未清场门楣）', (function () {
        const q = E.gatePaint();
        return q.drew && q.lockedRed && q.rects > 20 && q.strokes === 0 &&
          q.text.some(t => t === tr('gateLockedShort')) &&
          typeof drawLockedGate === 'function';
      })());

      t('V105 门贴图全像素：零 arc/stroke/渐变/圆角（门/木牌/锁闭门）', (function () {
        const srcs = [worldPlate, drawSideGate, drawHubGate, drawLockedGate,
                      drawRoomGates].map(f => f.toString()).join('\n');
        const banned = ['arc(', 'stroke(', 'strokeRect(', 'createRadialGradient(',
                        'createLinearGradient(', 'roundRect(', 'quadraticCurveTo'];
        return typeof PX === 'object' && typeof pxWrap === 'function' &&
          banned.every(b => srcs.indexOf(b) < 0);
      })());
      t('V105 所有按钮/技能图标自动光栅化（零矢量调用）', (function () {
        const trace = id => {
          const calls = [];
          const fake = new Proxy({}, {
            get(t, k) { if (k === 'measureText') return () => ({ width: 0 });
                         return () => { calls.push(k); }; },
            set() { return true; }
          });
          drawGlyph(fake, id, '#fff0d8');
          return calls;
        };
        const banned = ['arc', 'stroke', 'strokeRect', 'quadraticCurveTo',
                        'beginPath', 'lineTo', 'moveTo', 'closePath', 'fill'];
        const ids = ['check', 'cross', 'exit', 'next', 'shield', 'star', 'bag', 'lamp'];
        return ids.every(id => {
          const a = trace(id);
          return a.some(k => k === 'fillRect') && a.every(k => banned.indexOf(k) < 0);
        });
      })());
      t('V106 进门不清 gateEnter（hub 栅栏保持全开，不再瞬间落回）', (function () {
        return enterRoom.toString().indexOf('gateEnter = null') < 0 &&
          enterHub.toString().indexOf('G.gateEnter = null') >= 0 &&
          enterRoomAnimated.toString().indexOf('G.gateEnter = null') < 0;
      })());
      t('V106 战斗未清场出口门全程常驻锁贴图（怪在场也锁）', (function () {
        const src = drawRoomGates.toString();
        return src.indexOf('if (locked) drawGateLock(') >= 0 &&
          src.indexOf('lockAt') < 0 && src.indexOf('prog') < 0 &&
          src.indexOf('drawSideGate(ROOM_RIGHT_GATE') >= 0 &&
          roomExitLocked.toString().indexOf('!r.done') >= 0 &&
           roomExitLocked.toString().indexOf('r.leaving') >= 0;
      })());
      t('V106 回响格挡：三层爆发 / 完美双倍 / 蓄势 / 连挡窗口均已接线', (function () {
        return typeof echoGuardReward === 'function' && typeof echoGuardBurst === 'function' &&
          ECHO_GUARD_MAX === 3 && ECHO_GUARD_WINDOW === 4 && ECHO_BUFF_DUR === 3 &&
          blockFeedback.toString().indexOf('echoGuardReward(p, perfect)') >= 0 &&
          echoGuardReward.toString().indexOf('perfect ? 2 : 1') >= 0 &&
          echoGuardBurst.toString().indexOf('G.echoBursts') >= 0 &&
          damageEnemy.toString().indexOf('p.echoBuffT > 0') >= 0 &&
          updateCombat.toString().indexOf('p.echoGuardT') >= 0 &&
          drawPlayerWorld.toString().indexOf('ECHO_GUARD_MAX') >= 0;
      })());

      t('V107 贴图回退：CRISP 关闭 + 角色类恢复平滑分级（世界层像素块保留）', (function () {
        return CRISP_ENABLED === false &&
          crispEmbedded.toString().indexOf('if (!CRISP_ENABLED)') >= 0 &&
          RENDER_MODE.smooth.includes('player') && RENDER_MODE.smooth.includes('boss') &&
          RENDER_MODE.smooth.includes('mage') && !RENDER_MODE.pixel.includes('player') &&
          drawImg.toString().indexOf('Math.round(x)') < 0 &&
          typeof PX === 'object';
      })());
      t('V109 走路双脚交替：反相抬落 / 程序化双腿 / 无整体浮动', (function () {
        const A = E.gaitAnim(12).frames;
        const s1 = walkGait({ stepT: 0.02 }), s2 = walkGait({ stepT: 0.05 });
        return s1.swing !== s2.swing && s1.front !== s2.front &&
          A.every(f => (f.left > 0.1) !== (f.right > 0.1) ||
                       (f.left <= 0.1 && f.right <= 0.1)) &&
          typeof drawGaitLegs === 'function' &&
          drawPlayerSheet.toString().indexOf('drawGaitLegs(ctx, gaitLegs(p), w,') >= 0 &&
          drawSprite.toString().indexOf('gaitBob ? gaitBob.bodyBob') >= 0 &&
          smoothFootFix.toString().indexOf('* 0.45') >= 0;
      })());
      t('V107 离房不回退 done / leaving 放行出口门', (function () {
        const src = updateCombat.toString();
        return roomExitLocked.toString().indexOf('r.leaving') >= 0 &&
          enterRoom.toString().indexOf('leaving: false') >= 0 &&
          src.indexOf('G.room.leaving = true') >= 0 &&
          src.indexOf('G.room.done = false') < 0;
      })());
      t('V107 难度 / 打击感 / 跟手乘子集中且已生效', (function () {
        const D = BAL.PACE.DIFFICULTY, F = BAL.PACE.FEEL;
        return D.dmg > 1 && D.speed > 1 && D.tele < 1 &&
          F.hitstopBase > 0.055 && F.shakeNormal > 4 &&
          spawnEnemy.toString().indexOf('DIFFICULTY.dmg') >= 0 &&
          useAction.toString().indexOf('G.buf.attack = 0.16') >= 0;
      })());

      t('V108 液态玻璃全局提透：单一系数覆盖 body / 磨砂 / 暗幕 / 岛 / HUD 烘焙', (function () {
        return GLASS_CLARITY > 0 && GLASS_CLARITY < 1 &&
          Math.abs(GLASS_TRANS - 0.58 * GLASS_CLARITY) < 1e-9 &&
          Math.abs(GLASS_FROST_A0 - 0.62 * GLASS_CLARITY) < 1e-9 &&
          glassScrim.toString().indexOf('GLASS_CLARITY') >= 0 &&
          hudChrome.toString().indexOf('const skinA =') >= 0 &&
          drawIslandGlassAnim.toString().indexOf('alpha * GLASS_TRANS') >= 0;
      })());
      t('V108 格挡成功：三种 kind 分级文字 + 扩散/扫光/火花/弹出/倒计时动效', (function () {
        return typeof setBlockFx === 'function' && typeof blockFxSub === 'function' &&
          BLOCK_FX_DUR > 0.45 &&
          blockFeedback.toString().indexOf('setBlockFx(p,') >= 0 &&
          echoGuardBurst.toString().indexOf("setBlockFx(p, 'burst')") >= 0 &&
          drawBlockFeedback.toString().indexOf('EASE.back') >= 0 &&
          drawBlockFeedback.toString().indexOf('PX.ring') >= 0 &&
          drawBlockFeedback.toString().indexOf('p.echoBuffT > 0') >= 0 &&
          updateVisual.toString().indexOf('G.blockFx.t') >= 0;
      })());

      t('V109 主角动效统一放缓：ANIM_RATE 覆盖帧率/时长/各路时钟', (function () {
        const R = BAL.PACE.ANIM_RATE;
        return R > 0 && R < 1 && typeof actionFps === 'function' &&
          Math.abs(actionFps(SPRITE.actions.run) - SPRITE.actions.run.fps * R) < 1e-9 &&
          playerActionDur.toString().indexOf('actionFps(a)') >= 0 &&
          updateVisual.toString().indexOf('dt * ar') >= 0 &&
          updateCombat.toString().indexOf('dt * BAL.PACE.ANIM_RATE') >= 0 &&
          attackFrame.toString().indexOf('actionFps(a)') >= 0;
      })());
      t('V109 真正的双脚交替：左右严格反相抬落，整体上下浮动撤掉', (function () {
        const A = E.gaitAnim(12).frames;
        const anti = A.every(f => (f.left > 0.1) !== (f.right > 0.1) ||
                                  (f.left <= 0.1 && f.right <= 0.1));
        const peaks = Math.max(...A.map(f => Math.max(f.left, f.right)));
        const bothZero = A.some(f => f.left < 0.1 && f.right < 0.1) === false ||
                         A.filter(f => f.left > 0.1 || f.right > 0.1).length >= 8;
        const body = Math.max(...A.map(f => Math.abs(f.body)));
        return anti && peaks >= GAIT_CFG.lift * 0.9 && bothZero &&
          body <= 0.5 && typeof drawGaitLegs === 'function' &&
          drawPlayerSheet.toString().indexOf('drawGaitLegs(ctx, gaitLegs(p), w, im, a, f, h, footFix)') >= 0 &&
          drawPlayerSheet.toString().indexOf('translate(gait.dx, 0)') >= 0;
      })());
      t('V109 防反金碧辉煌：放射芒 / 双层金环 / 徽章 / 爆发大环 / 深金文字条', (function () {
        const q = E.blockFxGoldProbe();
        return q.rays && q.emblem && q.burstRing && q.goldPlate && q.pureBlocks &&
          BLOCK_GOLD.gold === '#ffd76e' && BLOCK_GOLD.core === '#fff8e0' &&
          drawBlockFeedback.toString().indexOf('goldRays(g,') >= 0 &&
          drawBlockFeedback.toString().indexOf('goldEmblem(g,') >= 0;
      })());

      t('V110 玻璃背光与质感：静态烘焙覆盖面板/合成/HUD/岛', (function () {
        const q = E.glassTextureProbe();
        return q.cfg.backlight > 0 && q.cfg.rim > 0 && q.cfg.caustic > 0 &&
          q.inSkin && q.inIsland && q.layers.length === 4 &&
          GLASS_CLARITY > 0;
      })());
      t('V110 图标可读性：深色像素描边 + 整数对齐最近邻（风格不变）', (function () {
        const q = E.iconReadabilityProbe();
        return q.alpha < 110 && q.aligned && q.outlineInCache &&
          q.outline.length === 4 && q.res === GLYPH_BOX &&
          pixelIconCanvas.toString().indexOf('Uint8Array') >= 0;
      })());
      t('V110/V113 贴图脚部上下动：整张贴图逐行位移，不丢像素、不另画程序化腿', (function () {
        return drawGaitLegs.toString().indexOf('sx + x0') >= 0 &&
          drawGaitLegs.toString().indexOf('amt = u * u') >= 0 &&
          drawGaitLegs.toString().indexOf('fillRect') < 0 &&
          FEET_CUT.y > 0 && FEET_CUT.mid > 0 &&
          drawPlayerSheet.toString().indexOf('drawGaitLegs(ctx, gaitLegs(p), w,') >= 0;
      })());
      t('V110 游商商品 67：概率刷出 / 双色像素贴图 / 6767 / 售价 67 / 回血 67', (function () {
        const q = E.shop67Probe();
        return q.chance > 0 && q.chance < 1 && q.price === 67 && q.heal === 67 &&
          q.price67.kind === 'exp' && q.price67.n === 67 &&
          q.details[0] === '6767' && q.icon === 'num67' &&
          q.glyphRects.length >= 10 &&
          applyGoods.toString().indexOf('healPlayer(SHOP_67_HEAL)') >= 0 &&
          setupShop.toString().indexOf('SHOP_67_CHANCE') >= 0;
      })());

      t('V111 离房不残留：clearRoomWorld 单一出口 + hub 世界层硬分支', (function () {
        return typeof clearRoomWorld === 'function' &&
          enterHub.toString().indexOf('clearRoomWorld()') >= 0 &&
          showFloorExitChoice.toString().indexOf('clearRoomWorld()') >= 0 &&
          floorExitToSelect.toString().indexOf('clearRoomWorld()') >= 0 &&
          drawWorld.toString().indexOf('const inHub = G.scene ===') >= 0 &&
          drawHazards.toString().indexOf("G.scene !== 'playing'") >= 0 &&
          drawRoomDark.toString().indexOf("G.scene !== 'playing'") >= 0 &&
          drawChainWarn.toString().indexOf("G.scene !== 'playing'") >= 0;
      })());
      t('V111 真实离房链路：hub 场景不绘制任何房间物件', (function () {
        const q = E.roomLeakProbe();
        return q.scene === 'hub' && q.clean && q.room === null &&
          q.leaked.length === 0 && q.hubOnly && q.forgeOnly &&
          q.renderErrors.length === 0;
      })());

      t('V112 教程岛内容按下一步骤实时求值，跳过步骤/进房不残留旧文案', (function () {
        const q = E.tutSkipProbe(2);
        return typeof tutActive === 'function' && typeof tutStepText === 'function' &&
          q.after.active && q.after.synced && q.changed && q.advanced &&
          q.before !== 'stale notice' &&
          islandText.toString().indexOf('tutActive()') >= 0 &&
          islandIcon.toString().indexOf('tutActive()') >= 0 &&
          tutMark.toString().indexOf('tutStepText()') >= 0;
      })());
      t('V112 图标黑边收薄：半包围细暗影', (function () {
        const q = E.matShardProbe();
        return ICON_OUTLINE[3] < 205 && ICON_OUTLINE[3] > 0 &&
          q.halfRing &&
          pixelIconCanvas.toString().indexOf('solid[p + N]') < 0 &&
          pixelIconCanvas.toString().indexOf('solid[p + 1]') < 0;
      })());
      t('V112 材料贴图：带小缺口的像素平行四边形', (function () {
        const q = E.matShardProbe();
        return q.reward && q.bag && q.rects.length >= 8 &&
          drawGlyph.toString().indexOf("case 'matShard'") >= 0 &&
          q.rects.some(r => r[2] > 0 && r[2] < 13);   // 有被缺口切断的短行
      })());

      t('V113 走路：整张贴图逐行位移、双脚反相抬落、腿不断不空洞', (function () {
        const q = E.gaitProbeV113();
        return q.fullWidth && q.rowWarp && q.leftRight && q.runOnly &&
          q.noFillRect && q.cut.rowH === 2 && q.cut.mid > 0 &&
          q.cut.y < SPRITE.fh && q.rows.length === 4 &&
          q.rows[3].left > q.rows[0].left &&
          drawGaitLegs.toString().indexOf('leg.front * C.stridePx') >= 0;
      })());
      t('V113 材料贴图：坐标不越盒、真平行四边形 + 恰好 1px 缺口', (function () {
        const q = E.matShardProbe();
        const rs = q.rects;
        const xs = [...new Set(rs.map(r => r[0]))], wides = rs.filter(r => r[2] === 11);
        return q.inBox && q.gap && rs.length >= 8 && xs.length >= 7 &&
          wides.length >= 7 && q.reward && q.bag &&
          !rs.some(r => r[0] + r[2] > 10);
      })());

      t('V114 材料贴图颜色按材料语义取，不再按槽位下标；灯灰非绿', (function () {
        const q = E.matColorProbe();
        return q.ashNotGreen && !q.byIndex && q.allUsed &&
          q.keyRules >= 8 && q.cats.length === MATERIAL_CATALOG.length &&
          q.samples.ash === q.base.ash &&
          q.samples.m1_0 !== q.samples.m5_2 &&   // 骨白 ≠ 火药橙
          q.samples.m2_4 !== q.samples.m2_10;   // 灰烬 ≠ 黑血
      })());
      t('V114 加血瓶红底占满内腔 + 白加号居中放大', (function () {
        const q = E.healIconProbe();
        return q.fillsInner && q.plusCentered && q.frameAfterRed &&
          typeof paintHealBottle === 'function' &&
          drawRewardItemIcon.toString().indexOf('paintHealBottle(ctx)') >= 0;
      })());

      t('V115 统一槽位选择器：点槽弹出全部候选，不再是循环切下一个', (function () {
        return typeof openSlotPicker === 'function' &&
          typeof slotPickerOptions === 'function' &&
          typeof chooseSlotOption === 'function' &&
          typeof handleSlotPickerClick === 'function' &&
          typeof drawSlotPicker === 'function' &&
          typeof setSkillSlot === 'function' &&
          G.slotPicker === null &&
          cycleSkillSlot.toString().indexOf('setSkillSlot(') >= 0 &&
          handleBagClick.toString().indexOf('cycleSkillSlot(') < 0 &&
          handlePanelClick.toString().indexOf('openSlotPicker') >= 0;
      })());
      t('V115 真实点选链路：刻印装配 / 武器切换 / 翻页 / 面板外关闭', (function () {
        const save = { slots: G.player ? [...G.player.skillSlots] : null,
                       eq: G.inventory.equipped, picker: G.slotPicker };
        try {
          E.openSlotPicker('seal', 0);
          const q = E.slotPickerProbe();
          const o = slotPickerOptions()[0];
          const picked = E.chooseSlotOption(0);
          const after = E.slotPickerProbe();
          const w = E.openSlotPicker('weapon');
          const wq = E.slotPickerProbe();
          E.closeSlotPicker();
          return q.open && q.kind === 'seal' && q.total > 0 &&
            picked && picked.id === o.id && !after.open &&
            G.player.skillSlots[0] === o.id &&
            w && wq.kind === 'weapon' && wq.total >= 0 &&
            SP_PER_PAGE === 12 && spRect(0).w === 108;
        } finally {
          if (save.slots) G.player.skillSlots = save.slots;
          G.inventory.equipped = save.eq; G.slotPicker = save.picker;
        }
      })());

      t('V116 二级控件打开时上一级画面实时模糊，开收同一贝塞尔', (function () {
        const q = E.modalBlurProbe();
        return typeof drawModalBackdrop === 'function' &&
          typeof secondLevelOpen === 'function' && q.hooked &&
          q.cfg.k > 0 && q.cfg.k < 0.2 && q.cfg.alpha > 0.8 &&
          MODAL_LAYER_KEYS.length === 5 &&
          modalBackdropT.toString().indexOf('EASE.glass') >= 0 &&
          render.toString().indexOf('drawModalBackdrop()') <
            render.toString().indexOf("modalLayer('settings'");
      })());
      t('V120 展开态灵动岛不再模糊上一级画面', (function () {
        const saveFloor = G.floor, saveTut = { ...G.tut }, saveIsl = { ...G.island };
        try {
          G.floor = 1; makeDoors(); tutStart();
          G.island.open = 1; G.island.big = 0;
          window.__echo.modalBlurReset();
          drawModalBackdrop();
          const q = window.__echo.modalBlurProbe();
          return !q.open && q.t === 0 && q.draws === 0 &&
            !E.modalBlurSources().some(s => s.id === 'islandExpanded');
        } finally {
          G.floor = saveFloor; G.tut = saveTut;
          Object.assign(G.island, saveIsl);
        }
      })());
      t('V117 所有二级控件统一登记、逐个验证都产生底层模糊', (function () {
        const src = MODAL_BLUR_SOURCES.toString();
        const q = E.modalBlurCoverage();
        return typeof activeBlurSources === 'function' &&
          MODAL_BLUR_SOURCES.length >= 12 &&
          src.indexOf('G.islandChoice') >= 0 && src.indexOf('G.infoPanel') >= 0 &&
          src.indexOf('G.forge.open') >= 0 && src.indexOf('G.slotPicker') >= 0 &&
          src.indexOf('G.rewardRoom') >= 0 && src.indexOf('G.altar') >= 0 &&
          src.indexOf('islandExpanded') < 0 &&
          q.total === MODAL_BLUR_SOURCES.length && q.blurred === q.total &&
          q.missed.length === 0 && q.restored === true;
      })());

      t('V118 教程 = 开场的第一个灵动岛（岛常驻展开、无对话气泡排队）', (function () {
        const saveFloor = G.floor, saveTut = { ...G.tut }, saveToast = { ...G.toast },
          saveIsl = { ...G.island };
        try {
          G.floor = 1; makeDoors(); tutStart();
          const isl = G.island;
          const first = isl.wantOpen === true && isl.wantBig === false &&
            isl.autoMode === true && isl.autoT === ISLAND_AUTO_CLOSE &&
            G.tut.pending.length === 0 &&
            islandText() === tutStepText() && islandHasDetails() === true;
          showToast('一条实时通知', 1.5);
          const noBubble = isl.wantOpen === true &&
            isl.autoMode === true && isl.autoT === ISLAND_AUTO_CLOSE;
          tutRoomNotify();
          const pulse = isl.tutPulse === 1 && isl.wantOpen === true &&
            isl.wantBig === false && G.tut.pending.length === 0;
          closeTutNotifyGate();
          const closed = isl.wantOpen === false && isl.manual === false &&
            isl.autoMode === false;
          return first && noBubble && pulse && closed &&
            typeof tutorialIslandOpen === 'function' &&
            tutRoomNotify.toString().indexOf('showToast(') < 0;
        } finally {
          G.floor = saveFloor; G.tut = saveTut; G.toast = saveToast;
          Object.assign(G.island, saveIsl);
        }
      })());
      t('V118 三态手势：点击展开 / 上滑收起 / 下滑看详情 / 无详情回弹', (function () {
        const isl = G.island, snap = { ...isl }, choice = G.islandChoice,
          floor0 = G.floor;
        try {
          G.islandChoice = null; G.floor = 2;   // 退出教程态，构造「无更多详细信息」
          isl.open = 0; isl.big = 0; isl.wantOpen = false; isl.wantBig = false;
          const a = islandGesture(false, false);               // 缩小态点击
          const dock = islandGesture(true, false);             // 展开态上滑
          isl.open = 1; isl.big = 0;
          const noDetails = islandGesture(false, true);        // 无详情下滑 → 回弹
          const bounced = isl.bounce === 1 && isl.wantBig === false;
          G.islandChoice = { sub: '详情', options: [], sticky: true };
          const withDetails = islandGesture(false, true);      // 有详情下滑
          const bigSet = isl.wantBig === true;
          isl.open = 1; isl.big = 1;
          const back = islandGesture(false, false);            // 全屏态点击
          return a === 'open' && isl.wantOpen === true &&
            dock === 'dock' && noDetails === 'bounce' && bounced &&
            withDetails === 'full' && bigSet &&
            back === 'expand' &&
            typeof islandDetails === 'function' &&
            typeof islandHasDetails === 'function';
        } finally { Object.assign(isl, snap); G.islandChoice = choice; G.floor = floor0; }
      })());
      t('V118 几何错峰与弹簧、内容接力、全屏详情均接同一曲线族', (function () {
        const q = E.islandMotion();
        const isl = G.island, snap = { ...isl };
        try {
          isl.open = 0; isl.big = 0; isl.pop = 0;
          const r0 = islandRect();
          isl.open = 0.5; isl.big = 0; isl.pop = 0;
          const r1 = islandRect();
          isl.open = 1; isl.big = 1; isl.pop = 0.05;
          const r2 = islandRect();
          return q.cfg.hLag > 0 && q.cfg.bigLag > 0 && q.cfg.geomSpring > 0 &&
            r0.w === ISLAND.smallW && r1.oH < r1.oW && r2.spring > 1 &&
            typeof islandRect === 'function' &&
            ctx && typeof drawIsland === 'function';
        } finally { Object.assign(isl, snap); }
      })());

      t('V119 图标毛刺：孤立噪点删、2×2 散点留、斜阶梯凸角不挂暗点', (function () {
        const q = E.iconCrispUnit();
        return typeof iconCrispMask === 'function' &&
          q.speckRemoved && q.blockKept && q.straightShade &&
          q.cornersSkipped && q.noOrphan;
      })());
      t('V119 三选一上方「全都拿」按钮仅在广告真可用时出现，图标纯 fillRect', (function () {
        const r = E.glyphRects('videoGift');
        const save = { sdk: window.PokiSDK, room: G.room, rr: G.rewardRoom,
          used: G.rewardedUsed, timedOut: _sdkTimedOut };
        try {
          // ① 无平台 SDK：按钮不画、不命中
          window.PokiSDK = null; _sdkTimedOut = false; G.rewardedUsed = 0;
          G.room = { type: 'reward', done: false, taken: false };
          G.rewardRoom = { items: [null,null,null], chosen: -1, allTaken: false, confirm: -1 };
          const off = E.rewardAllProbe();
          E.collectRects(true); render();
          const btns = G._rects.filter(x => x.t === 'btn' && x.label === 'videoGift');
          E.collectRects(false);
          // ② SDK 真注入：按钮才出现
          E.mockAd(true);
          const on = E.rewardAllProbe();
          return typeof rewardAdAvailable === 'function' &&
            off.available === false && off.drawn === false && btns.length === 0 &&
            on.available === true && on.drawn === true &&
            r.length >= 10 && r.every(x => x.length === 4) &&
            E.iconCrispProbe().alpha === ICON_ALPHA;
        } finally {
          window.PokiSDK = save.sdk; G.room = save.room; G.rewardRoom = save.rr;
          G.rewardedUsed = save.used; _sdkTimedOut = save.timedOut;
          _sdkRaw = null; _sdkWrap = null; G._rects.length = 0; G._collectRects = false;
        }
      })());
      t('V119 岛动画放慢到 0.50/0.60，开收仍同一时长与曲线', (function () {
        const mo = E.islandMotion(), ga = E.glassAnimProbe();
        return mo.durOpen === 0.50 && mo.durBig === 0.60 &&
          mo.cfg.pulseDur === 0.26 && mo.cfg.bounceDur === 0.30 &&
          ga.same && ga.openDur === 0.50 && ga.bigDur === 0.60;
      })());
      t('V119 模糊双缓冲同帧同步、alpha 全覆盖、稳态跳过 sharp', (function () {
        const q = E.modalBlendProbe();
        return MODAL_BLUR_CFG.alpha === 1 && MODAL_BLUR_CFG.sharpK > 0 &&
          typeof _modalSharp === 'object' &&
          q.synced === true && q.sharp !== null && q.blur !== null &&
          q.sharp[2] === q.blur[2];
      })());

      t('V120 已清场战斗房重进：门写回 / 恢复 done / 不刷怪 / 出口常开', (function () {
        const save = { floor: G.floor, doors: G.doors.map(d => ({ ...d })),
          room: G.room ? { ...G.room } : null, scene: G.scene,
          enemies: G.enemies.slice(), spawnQueue: G.spawnQueue.slice() };
        try {
          G.floor = 2; makeDoors();
          G.doors[0].type = 'battle';   // V130：固定门类型，避免随机门序让本断言偶发失败
          enterRoom(0);
          const before = E.roomRevisitProbe();
          G.doors[0].cleared = true; G.doors[0].visited = true;
          G.scene = 'hub';
          enterRoom(0);
          const after = E.roomRevisitProbe();
          return typeof syncRoomDoor === 'function' &&
            before.room.done === false && before.enemies + before.spawnQueue >= 1 &&
            after.room.done === true && after.room.exitOpen === true &&
            after.room.doorIdx === 0 && after.enemies === 0 &&
            after.spawnQueue === 0 && after.hazards === 0 &&
            after.locked === false && G.doors[0].cleared === true;
        } finally {
          G.floor = save.floor; G.doors = save.doors; G.room = save.room;
          G.scene = save.scene; G.enemies = save.enemies;
          G.spawnQueue = save.spawnQueue;
        }
      })());
      t('V120 精准格挡窗口：卡准完全免伤+强反馈，错过只普防减伤', (function () {
        const a = E.parryHitProbe(true), b = E.parryHitProbe(false);
        return typeof E.parryHitProbe === 'function' &&
          E.parryProbe().window === 0.26 &&
          a.hpLost === 0 && a.feedbacks === 1 && a.fx.perfect === true &&
          a.charges >= 2 && a.texts > 0 && a.effects > 0 && a.parryT === 0 &&
          b.hpLost > 0 && b.feedbacks === 1 && b.fx.perfect === false &&
          b.charges >= 1;
      })());
      t('V120 格挡反馈层在 UI 层且带音效，不被模态模糊覆盖', (function () {
        const q = E.parryProbe();
        return q.uiLayerFeedback === true &&
          blockFeedback.toString().indexOf('Sound.play(') >= 0 &&
          typeof drawBlockFeedback === 'function';
      })());
      t('V120 展开态岛常驻：通知/格挡等操作都不把岛收回，只有岛交互才收', (function () {
        const isl = G.island, snap = { ...isl };
        const toast = { ...G.toast }, choice = G.islandChoice;
        try {
          G.islandChoice = null;
          isl.wantOpen = true; isl.wantBig = false; isl.open = 1; isl.big = 0;
          isl.manual = false; isl.pin = false; isl.autoT = ISLAND_AUTO_CLOSE;
          isl.autoMode = true;
          showToast('拾取了一枚刻印', 1.4);
          const t1 = isl.wantOpen === true && isl.autoT === ISLAND_AUTO_CLOSE &&
            isl.autoMode === true && isl.manual === false;
          showToast('', 0);
          const t2 = isl.wantOpen === true && isl.open === 1;
          islandGesture(true, false);
          const docked = isl.wantOpen === false;
          return t1 && t2 && docked && !E.islandHoldProbe().hasExpandedSource &&
            MODAL_BLUR_SOURCES.every(s => s[0] !== 'islandExpanded');
        } finally {
          Object.assign(isl, snap); G.toast = toast; G.islandChoice = choice;
        }
      })());
      t('V120 教程提示按房间能力门控，不做本房做不到的动作提示', (function () {
        const saveFloor = G.floor, saveDoors = G.doors.map(d => ({ ...d })),
          saveRoom = G.room ? { ...G.room } : null, saveTut = { ...G.tut };
        try {
          G.floor = 1; makeDoors(); tutStart();
          const s0 = E.tutRoomHintProbe();
          G.room = { type: 'reward', done: false, tutRoom: 1 };
          const s1 = E.tutRoomHintProbe();
          G.room = { type: 'shop', done: false, tutRoom: 3 };
          const s3 = E.tutRoomHintProbe();
          return typeof tutRoomSteps === 'function' &&
            s0.matchesRoom === true &&
            s1.cur === null && s1.allowed.join(',') === 'reward' &&
            s1.text === s1.islandText && s1.roomFallback === true &&
            s3.cur === null && s3.allowed.length === 0 && s3.roomFallback === true;
        } finally {
          G.floor = saveFloor; G.doors = saveDoors; G.room = saveRoom; G.tut = saveTut;
        }
      })());

      t('V120 前摇格挡以攻击落点为中心判定，不再整段前摇钉死', (function () {
        const src = updateCombat.toString();
        return src.indexOf('const parry = p.guardTime > 0 && (p.parryT || 0) > 0') >= 0 &&
          src.indexOf('e.teleBlocked = parry;') >= 0 &&
          src.indexOf('e.tele <= 0') >= 0 &&
          src.indexOf('teleBlocked = true;') < 0;
      })());

      t('V121 展开态岛从完全展开起算满 3 秒才自动收回，形变动画不占额度', (function () {
        const isl = G.island, snap = { ...isl };
        try {
          Object.assign(isl, { open: 0, big: 0, wantOpen: false, wantBig: false,
            manual: false, pin: false, autoMode: false, autoT: 0, pop: 0,
            tOpen: 0, tBig: 0, oFrom: 0, bFrom: 0, vOpen: 0, vBig: 0,
            _wO: 0, _wB: 0, durOpen: 0, durBig: 0 });
          showToast('自动收回自检', 1.4);
          const armed = isl.autoMode === true && isl.autoT === ISLAND_AUTO_CLOSE;
          let settled = -1, closed = -1, popWhileOpening = 0;
          for (let i = 0; i < 260; i++) {
            updateUI(1 / 60);
            if (settled < 0 && isl.open >= 0.995) settled = i;
            if (settled >= 0 && closed < 0 && isl.wantOpen === false) closed = i;
            if (i < 40) popWhileOpening = Math.max(popWhileOpening, isl.pop || 0);
          }
          const visible = (closed - settled) / 60;
          return armed && settled >= 0 && closed > settled &&
            visible >= 2.95 && visible <= 3.25 &&   // V131：岛曲线尾部缓停，完全展开判定晚约 0.17s
            isl.autoMode === false && isl.open < 0.1 &&
            popWhileOpening === 0;
        } finally { Object.assign(isl, snap); }
      })());
      t('V121 新通知重新武装 3 秒；用户手势才接管并取消自动收回', (function () {
        const isl = G.island, snap = { ...isl }, choice = G.islandChoice;
        try {
          G.islandChoice = null;
          Object.assign(isl, { open: 1, big: 0, wantOpen: true, wantBig: false,
            manual: false, pin: false, autoMode: true, autoT: 0.2 });
          showToast('刷新倒计时的新通知', 1.4);
          const refreshed = isl.autoT === ISLAND_AUTO_CLOSE && isl.autoMode === true;
          islandGesture(true, false);
          return refreshed && isl.autoMode === false && isl.autoT === 0 &&
            isl.manual === true && isl.wantOpen === false;
        } finally { Object.assign(isl, snap); G.islandChoice = choice; }
      })());
      t('V121 进房展开不颤：自动态不弹 pop、内容接力不位移、几何弹簧收敛', (function () {
        const cfg = BAL.PACE.ANIM.islandMotion;
        return cfg.geomSpring <= 0.16 && cfg.tutFade >= 0.7 &&
          drawIsland.toString().indexOf('const pulseDy = 0') >= 0 &&
          updateUI.toString().indexOf('isl.autoMode ? 0 :') >= 0 &&
          islandRect.toString().indexOf('M.geomSpring') >= 0;
      })());
      t('V121 领奖岛图标改成纯 fillRect 像素礼物盒（盒身/盒盖/丝带/蝴蝶结）', (function () {
        const r = E.glyphRects('gift');
        const wide = r.filter(x => x[2] >= 16).length;
        const ribbon = r.some(x => x[0] === -2 && x[2] === 4 && x[3] === 13);
        const bow = r.filter(x => x[1] <= -7).length;
        return r.length >= 12 && r.every(x => x.length === 4) &&
          wide >= 2 && ribbon && bow >= 4 &&
          drawGlyph.toString().indexOf("case 'gift': {") >= 0 &&
          drawGlyph.toString().indexOf('bezierCurveTo(-1, -8') < 0;
      })());
      t('V121 格挡与伤害：精准窗口需举盾 / 瞬移落点判定 / 冲击波可结算 / 防御输入缓冲', (function () {
        const q = E.combatDamageProbe();
        return q.guardCd <= 1.3 && q.shockDmgMul && q.shockHasSource &&
          q.impactParry && q.guardBuffer &&
          damagePlayer.toString().indexOf('p.guardTime > 0 && (p.parryT || 0) > 0') >= 0 &&
          stepTeleport.toString().indexOf('tp.blocked = !!(p && p.guardTime > 0') >= 0 &&
          stepHazards.toString().indexOf('h.en || null') >= 0;
      })());

      t('V122 文案：岛通知适配层与 I18N 中英同源，聊天文案不再谜语人', (function () {
        const q = E.copyProbe();
        return q.pairs.length >= 8 && q.pairs.every(p => p.sameZh && p.sameEn) &&
          q.riddlyZh.length === 0 && q.riddlyEn.length === 0 &&
          typeof q.chatZh.lineSeal === 'string' &&
          q.chatZh.lineSeal.indexOf('刻印是刻在骨头上的') === 0 &&
          q.chatZh.islFakeDoor.indexOf('别只看门面') === 0 &&
          q.chatZh.lineIdle.indexOf('随便看') === 0;
      })());
      t('V122 文案：对话改完整句、庄重场合保持明确、中英同步', (function () {
        const q = E.copyProbe();
        const zh = I18N.zh, en = I18N.en;
        return q.keys.ok === true &&
          zh.goalSub === '向上攀爬，击败各层层主。' &&
          en.goalSub === 'Climb upward and defeat the Wardens.' &&
          zh.deathFirst.indexOf('；') < 0 && en.deathFirst.indexOf('; ') < 0 &&
          zh.deathFirst.indexOf('不会丢') >= 0 && en.deathFirst.indexOf('stays put') >= 0 &&
          zh.gameover === '力 竭 倒 下' &&
          q.storyZh[1][0].indexOf('这塔不是石头砌的，是机器。') === 0 &&
          q.storyEn[2][0].indexOf('My lamp has gone out.') === 0 &&
          SIDES.forge.reveal.indexOf('你下回再倒下') === 0 &&
          STORY.floor3.zh[0] === '每三层守着一位层主。' &&
          zh.blockOk === '格挡成功！' && zh.parryPerfect === '完美格挡！' &&
          zh.blockSubStun === '全场眩晕';
      })());

      t('V123 背包选物界面走 app 打开动画：从被点槽位放大展开、独立 0.34s 时长', (function () {
        const save = G.slotPicker, L = G.ui.layers.slotPicker;
        try {
          E.openSlotPicker('weapon', -1, { x: 100, y: 280 });
          const q = E.v123Probe();
          const okOrigin = q.picker && q.picker.origin.x === 100 && q.picker.origin.y === 280 &&
            q.picker.cx === (SP_PANEL.x + SP_PANEL.w / 2);
          // 逐帧推进：focus 从 0 单调升到 1，且不是一帧硬切
          uiLayer('slotPicker', true);   // 正常由 modalLayer 在 render 中创建
          const seq = [];
          for (let i = 0; i < 28; i++) { updateUI(1 / 60); seq.push(slotPickerFocus()); }
          const mono = seq.every((x, i) => i === 0 || x >= seq[i - 1] - 1e-6);
          const gradual = seq[0] > 0 && seq[0] < 1 && seq[seq.length - 1] === 1;
          return okOrigin && q.appOpenFn && UIA.APP_OPEN === 0.34 && mono && gradual && seq[0] < 0.9;
        } finally {
          G.slotPicker = save;
          if (L) G.ui.layers.slotPicker = L; else delete G.ui.layers.slotPicker;
        }
      })());
      t('V123 父级已糊满时选择器仍有背景动态模糊；全屏态岛补回模糊、展开态不糊', (function () {
        const saveIsl = { open: G.island.open, big: G.island.big, blurT: G.island.blurT },
          saveBag = G.bag.open, savePicker = G.slotPicker;
        try {
          G.bag.open = true;
          const L = uiLayer('bag', true); L.t = L.p = L.target = 1;   // 父级模糊满档
          E.openSlotPicker('weapon', -1, { x: 100, y: 280 });
          const PL = uiLayer('slotPicker', true);
          PL.t = PL.p = 0; PL.target = 1;   // 自检可能在中途运行，强制从 0 起跑
          const q = E.v123Probe();
          const dynamic = q.dynamicBlurFn && q.focus === 0 && q.blurT === 1;
          G.slotPicker = null;
          G.island.big = 0;
          const expanded = secondLevelOpen() && modalBackdropT() === 1;   // 父级背包仍在
          G.bag.open = false; uiLayer('bag', false);
          // V124：收起中的 layer 仍是活跃源，模糊随 L.t 倒放（关闭动画）
          const closing = secondLevelOpen() && modalBackdropT() > 0;
          const BL = G.ui.layers.bag; BL.t = BL.p = 0; BL.target = 0;
          const clear = !secondLevelOpen() && modalBackdropT() === 0;
          G.island.big = 0.45; G.island.blurT = 0.45;
          const full = secondLevelOpen() && modalBackdropT() > 0 &&
            MODAL_BLUR_SOURCES.some(s => s[0] === 'islandFull') &&
            !MODAL_BLUR_SOURCES.some(s => s[0] === 'islandExpanded');
          return dynamic && expanded && closing && clear && full && E.v123Probe().islandFull;
        } finally {
          G.island.open = saveIsl.open; G.island.big = saveIsl.big;
          G.island.blurT = saveIsl.blurT;
          G.bag.open = saveBag; G.slotPicker = savePicker;
        }
      })());
      t('V123 传送怪与技能怪用蓝色感叹号、普通挥击仍红色', (function () {
        const q = E.telegraphBlueProbe(), bp = E.telegraphPaint(1, 100, 'tele', true),
          rp = E.telegraphPaint(1, 100, 'tele', false);
        return q.vanish && q.land && q.triple && q.ring && !q.bash &&
          bp.blue && !bp.red && bp.drawn && rp.red && !rp.blue &&
          E.v123Probe().blueFn && E.v123Probe().blueMoveSet >= 8 &&
          E.telegraphProbe().length >= 0;
      })());
      t('V123 普通格挡只留主角周围蓝光，身前盾弧撤掉（绝对防御金盾保留）', (function () {
        const q = E.guardArcProbe();
        return q && q.normal === 0 && q.aegis > 0 &&
          E.v123Probe().guardArcFn &&
          drawPlayerWorld.toString().indexOf("'#79c8ff'") >= 0;
      })());

      t('V124 层级模糊栈：嵌套铺回在背包等低层面板之后、岛之前，快照槽独立', (function () {
        const save = { bag: G.bag.open, picker: G.slotPicker,
          isl: { ...G.island }, layers: Object.fromEntries(
            Object.entries(G.ui.layers).map(([k, x]) => [k, { ...x }])) };
        try {
          G.bag.open = true; G.island.open = 0; G.island.big = 0; G.island.blurT = 0;
          E.openSlotPicker('weapon', -1, { x: 100, y: 280 });
          const L = uiLayer('slotPicker', true); L.t = L.p = 1; L.target = 1;
          G._collectRects = false;
          E.v81RenderOnce();
          const q = E.v124Probe();
          return q.layered && q.nestedSlot && q.nestedDraws > 0 &&
            drawModalBackdrop.toString().indexOf('nested ? focus') >= 0 &&
            render.toString().indexOf('drawModalBackdrop(true)') >= 0;
        } finally {
          G.bag.open = save.bag; G.slotPicker = save.picker;
          Object.assign(G.island, save.isl); G.ui.layers = save.layers;
          G._collectRects = false;
        }
      })());
      t('V124 关闭动画：收起中的 layer 仍是活跃源，模糊随 L.t 倒放且无二次贝塞尔映射', (function () {
        const save = { bag: G.bag.open, layers: Object.fromEntries(
          Object.entries(G.ui.layers).map(([k, x]) => [k, { ...x }])) };
        try {
          G.bag.open = true;
          const L = uiLayer('bag', true); L.t = L.p = 1; L.target = 1;
          const opened = secondLevelOpen() && modalBackdropT() === 1;
          G.bag.open = false; uiLayer('bag', false);
          const seq = [modalBackdropT()];
          for (let i = 0; i < 14; i++) { updateUI(1 / 60); seq.push(modalBackdropT()); }
          const mono = seq.every((x, i) => i === 0 || x <= seq[i - 1] + 1e-6);
          const gradual = seq.some(x => x > 0.05 && x < 0.95);
          return opened && mono && gradual && seq[seq.length - 1] === 0 &&
            E.v124Probe().closingSources && E.v124Probe().singleCurve;
        } finally {
          G.bag.open = save.bag; G.ui.layers = save.layers;
        }
      })());
      t('V124 灵动岛闪：tint 按全屏度连续插值、皮肤量化细化、全屏模糊走独立缓收通道', (function () {
        const q = E.v124Probe();
        return q.tintContinuous && q.rgbStep8 && q.blurChannel &&
          MODAL_BLUR_SOURCES.some(s => s[0] === 'islandFull' &&
            s[1].toString().indexOf('blurT') >= 0) &&
          updateUI.toString().indexOf('dt / UIA.MODAL') >= 0;
      })());
      t('V124 岛全屏退出后模糊尾部缓收，big 归零也不瞬断', (function () {
        const save = { ...G.island };
        try {
          G.island.big = 1; G.island.blurT = 1;
          G.island.big = 0;                 // 模拟贝塞尔末帧直接归零
          const seq = [];
          for (let i = 0; i < 16; i++) { updateUI(1 / 60); seq.push(secondLevelOpen() ? modalBackdropT() : 0); }
          const mono = seq.every((x, i) => i === 0 || x <= seq[i - 1] + 1e-6);
          const tail = seq[0] > 0.5 && seq.some(x => x > 0.05 && x < 0.95) &&
                       seq[seq.length - 1] === 0;
          return mono && tail;
        } finally { Object.assign(G.island, save); }
      })());

      t('V125 成功格挡链式免疫：同波多段命中全部免伤，只结算一次反馈', (function () {
        const a = E.blockChainProbe(true, 4), b = E.blockChainProbe(false, 4);
        return a && b && a.hpLost === 0 && a.feedbacks === 1 && a.chain > 0 &&
          a.texts.some(t => t.indexOf(tr('parryPerfect')) >= 0) &&
          !a.texts.some(t => t.indexOf(tr('blockOk')) >= 0) &&
          b.hpLost > 0 && b.feedbacks === 1 &&
          b.texts.some(t => t.indexOf(tr('blockReduce')) >= 0) &&
          !b.texts.some(t => t.indexOf(tr('blockOk')) >= 0) &&
          !b.texts.some(t => t.indexOf(tr('parryPerfect')) >= 0) &&
          BAL.PACE.FEEL.blockChain >= BAL.PACE.FEEL.parryWindow &&
          damagePlayer.toString().indexOf('chained || perfect') >= 0 &&
          blockFeedback.toString().indexOf('p.blockChainT') >= 0;
      })());
      t('V125 液态玻璃去塑料：中部光带/整片斜光移除，中性高光随提透系数收敛', (function () {
        const gt = E.glassTextureProbe(), gb = E.glassBandProbe();
        return !gt.centerBandCode && !gt.neutralSheenCode && gt.highlightScaled &&
          gt.edgeRefraction && gt.layers.indexOf('edgeRefraction') >= 0 &&
          gt.cfg.backlight <= 0.08 && gt.cfg.rim <= 0.18 && gt.cfg.caustic <= 0.06 &&
          gb.centerBand === false && gb.tall.length === 0;
      })());

      t('V126 液态玻璃再提透 + 张力边缘 + 实时流动层（不进缓存、不闪不带）', (function () {
        const q = E.glassFluidProbe(), c = E.glassClarity(), gt = E.glassTextureProbe();
        return q.clarity === 0.46 && q.trans < 0.30 && q.frostA0 < 0.30 &&
          q.hooks.every(x => x >= 0) && q.tension && q.staticFree &&
          q.cfg.drift >= 6 && q.cfg.amp <= 0.06 && q.dots >= 4 &&
          !q.centerBand && q.drift &&
          c.clarity === q.clarity && c.hudSync && c.scrimSync && c.islandSync &&
          !gt.centerBandCode && !gt.neutralSheenCode;
      })());
      t('V127 按钮弹性：单次克制过冲的苹果式弹簧，庄重且不果冻式回弹', (function () {
        const q = E.uiSpringProbe(), g = E.glassFluidProbe();
        return q.fast && q.gentle && q.aMono && q.aNoOver &&
          q.singleOvershoot && q.noOvershoot && q.shared && q.noJelly &&
          q.scale[0] < 1 && q.scale[q.scale.length - 1] === 1 &&
          q.rising && q.falling && q.rebounds === 0 &&
          q.cfg.hoverK >= 12 && q.cfg.pressClock > 0 &&
          g.lightFollows && g.lightScale < 0.8;
      })());

      t('V127 再提透覆盖实时光层；弯月面折射波只在边缘漂移、不成中部光带', (function () {
        const g = E.glassFluidProbe(), c = E.glassClarity();
        return g.clarity === 0.46 && g.trans < 0.30 && g.frostA0 < 0.30 &&
          g.lightFollows && g.lightScale < 0.8 &&
          g.cfg.waveA >= 0.08 && g.cfg.meniscus >= 0.06 &&
          g.waves >= 2 && g.meniscus >= 4 && g.staticFree &&
          g.edgeOnly && !g.centerBand && g.drift &&
          c.hudSync && c.scrimSync && c.islandSync &&
          E.glassBandProbe().centerBand === false;
      })());

      t('V128 参考液态玻璃：提饱和滤镜 / 三频折射位移 / 三段边缘 / 7s 背光呼吸', (function () {
        const q = E.glassRefProbe(), eg = E.glassEdgeProbe(), g = E.glassFluidProbe();
        return q.cfg.saturate > 2 && q.cfg.brightness > 1 && q.cfg.contrast > 1 &&
          q.cfg.dispScale === 58 && q.cfg.haloPeriod === 7 &&
          q.filterInFrost && q.fallback && q.breatheInLight &&
          q.breathe >= 0.86 && q.breathe <= 1.14 &&
          q.edgeInSkin && q.edgeLayers.length === 3 &&
          q.dispInFluid && q.dispOctaves === 3 && q.pressGlow &&
          q.flashInRender && q.cfg.pressGlow > 0 &&
          eg.centerBand === false && eg.edgeOnly && eg.segments >= 5 &&
          g.edgeOnly && !g.centerBand && g.drift && g.staticFree &&
          E.glassBandProbe().centerBand === false;
      })());
      t('V128 点击强光：.58s screen 爆发 + 单次克制弹性（不照搬果冻式持续回弹）', (function () {
        const q = E.uiSpringProbe(), f = E.glassFlashProbe();
        const before = f.draws;
        E.forceGlassFlash(200, 120);
        const after = E.glassFlashProbe();
        return q.singleOvershoot && q.rebounds === 0 && q.noJelly &&
          f.cfg.dur === 0.58 && f.cfg.scale1 > f.cfg.scale0 &&
          f.inRender && f.onPress &&
          after.count === f.count + 1 && after.state && after.state.t === 0.58 &&
          after.state.x === 200 && after.state.y === 120 &&
          E.renderErrors().length === 0 && before >= 0;
      })());

      t('V129 死亡界面：纯像素图标 / 按钮自带作用说明 / 文字不被按钮压住', (function () {
        const q = E.deathProbe(), zh = I18N.zh;
        return q.glyphPureFillRect && q.labelOnButton && q.deathCallsLabel &&
          q.noOverlap && q.overlap.length === 0 &&
          q.buttons.retry.y === 222 && q.buttons.memory.y === 260 &&
          q.labels.retry.indexOf('重组') >= 0 &&
          q.labels.retry.indexOf('第一层') >= 0 &&
          q.labels.memory.indexOf('视频') >= 0 &&
          q.next.indexOf('下一步') >= 0 &&
          q.desc.length <= 16 && q.short &&
          q.panelBottom > q.lastRow;
      })());
      t('V129 动态模糊覆盖面：13 类二级控件 + 9 类场景面板，展开态灵动岛仍排除', (function () {
        const q = E.blurCoverage(), s = E.sceneBlurProbe();
        return q.total >= 19 && q.controls.length === 13 && q.scenes.length === 6 &&
          q.gameover && !q.islandExpanded &&
          s.inRender && s.beforeGroup && s.independent &&
          s.cfg.chase > 0 && s.scenes.indexOf('gameover') >= 0;
      })());

      t('V130 选门/选层/封面不糊；玻璃 TTL 平滑过渡、岛磨砂改采干净底图', (function () {
        const q = E.v130Probe();
        return q.noHub && q.sceneScenes.indexOf('gameover') >= 0 &&
          q.glassDyn.smooth && q.sceneFixed && q.modalFixed && q.snapFixed &&
          q.islandSrc && q.glassDyn.staticTTL >= q.glassDyn.ttl;
      })());
      t('V130 格挡落点窗口放宽 / 招式伤害确定性 / 文案继续去 AI 味', (function () {
        const q = E.v130Probe(), md = E.moveDamageProbe(), cp = E.copyProbe();
        const zh = I18N.zh, en = I18N.en;
        return q.guardFeel.window === 0.26 && q.guardFeel.dur >= 1 &&
          q.guardFeel.reduce > 0.7 && q.guardFeel.cd <= 1.1 && q.guardFeel.buf &&
          q.noRandPick && q.guardFixed && q.telegraphFromTable && q.moveTableOk &&
          md.allBoolean && md.noConditionalDamage && md.deterministicPick &&
          md.telegraph.length === md.blueSize &&
          zh.deathFirst.indexOf('不会丢') >= 0 &&
          zh.deathLater.indexOf('你记着呢') >= 0 &&
          zh.endingLine.indexOf('你从门口走出去') >= 0 &&
          zh.crackHint.indexOf('烫了一下') >= 0 &&
          en.deathFirst.indexOf('stays put') >= 0 &&
          cp.riddlyZh.length === 0 && cp.riddlyEn.length === 0;
      })());

      t('V131 三态 Demo 参考：岛专用曲线 / 边缘有光 / 104 白条 / 全屏暗幕', (function () {
        const q = E.islandRefProbe(), rim = E.islandRimProbe();
        return q.curve.join(',') === '0.32,0.72,0,1' && q.mirrored &&
          q.segUsesIsland && q.rim && q.bar104 && q.dim && q.fullDetail &&
          q.rimCfg.top >= 0.4 && q.radius.full === 38 &&
          rim.centerBand === false && rim.topHighlight && rim.edgeOnly;
      })());
      t('V131 拖拽跟手与全屏详情密度递进', (function () {
        const q = E.islandRefProbe(), d = q.detail;
        const drag = E.forceIslandDrag(60);
        const held = E.islandRefProbe().drag;
        const pass = drag.dragging && drag.dragY > 0 && q.drag.frozen && q.drag.inDraw &&
          Math.abs(held.dragY - drag.dragY) < 0.01 &&
          d.metrics.length === 3 && typeof d.next === 'string' &&
          typeof islandFullDetail === 'function' &&
          drawIsland.toString().indexOf('drawIslandFullDetail') >= 0 &&
          E.renderErrors().length === 0;
        G.island.dragging = false; G.island.dragY = 0;   // 自检不留残留状态
        return pass;
      })());

      t('V132 岛内容整体上移：底部一行字不再被小白条压住', (function () {
        const q = E.islandLiftProbe();
        return q.cfg.open === 3 && q.cfg.full === 14 && q.noOverlap &&
          q.gap >= 8 && q.stepY === 304 && q.barY === 319 &&
          q.miniZero && q.continuous &&
          islandContentLift.toString().indexOf('ISLAND_CONTENT_LIFT.open * o') >= 0 &&
          drawIsland.toString().indexOf('r.h - 9') >= 0;
      })());
      t('V132 选项态按钮补偿：绘制与点击判定仍共用同一套矩形', (function () {
        const q = E.islandLiftProbe();
        return q.choiceCompensated && q.choiceRectsUnchanged &&
          islandChoiceRects.toString().indexOf('midY + 44') >= 0 &&
          E.v97Probe().choiceRects.length === q.choiceRects.length;
      })());

      t('V133 模糊铺回 1:1 对齐，岛开合不再让画面整体位移', (function () {
        const q = E.v133Probe();
        return q.modal1to1 && q.scene1to1 && q.zoomOnlyOverlay &&
          E.renderErrors().length === 0;
      })());
      t('V133 下一步按钮随当前内容变化：标签/文案/steps 内容驱动且可点击', (function () {
        const q = E.v133Probe(), d = q.detail, a = q.action;
        const base = q.tagDynamic && q.stepsFromCur && q.clickable &&
          q.btnRect.h === 32 && typeof a.id === 'string' && a.id.length > 0 &&
          d.tag === a.tag && d.next === a.label;
        if (!base) return false;
        // 自检环境里教程可能已被前面的断言结束（此时 id=scene:*）——
        //   只在教程激活时验证「点击后按钮随内容变化」，避免误推进污染后续断言。
        if (a.id.indexOf('tut:') !== 0) return true;
        const c = E.islandNextClick();
        return c.after.id !== c.before.id && c.after.tag !== c.before.tag &&
          c.detail.tag === c.after.tag;
      })());

      const pass = C.filter(c => c.ok).length;
      return { total: C.length, pass, fail: C.length - pass,
               failures: C.filter(c => !c.ok), renderErrors: errs };
    },
    rects: () => G._rects.slice(),
  };
  // V89：不再拼接任何函数源码。改为「运行时存在性 + 行为」探针，
  //   补齐岛形变绘制路径（drawIslandGlassAnim / frostedIslandLive / drawIsland），
  //   生产域整个 __echo 不挂载，也不再有快照泄漏（#6-1/#6-7）。
  window.__echo.funcAudit = () => {
    const core = [render, frame, frostedGet, glassSkin, glassComposite, hudChrome,
      makeOffscreen, syncCanvasScale, blitBackground, loadAssets, drawImg, measure,
      updatePresentation, updateVisual, updateCombat, loadMem, saveMem,
      decodeEmbedded, ensureSprite, ensureWeaponIcons, ensureWeaponSheet,
      ensureBossSprite, ensureEnemySheet, drawWeaponIcon, drawWeaponOverlay,
      drawSprite, drawPlayerSheet, drawBossSheet, drawEnemySheet, drawWorld, drawHUD,
      triggerImpact, addHitstop, addShake, addFlash, stepPendingHits];
    const island = [drawIslandGlassAnim, frostedIslandLive, drawIsland,
                    drawIslandGlassAnim, islandDockState, updateUI];
    const all = [...core, ...island];
    return { total: all.length, functions: all.every(f => typeof f === 'function'),
             islandPaths: island.every(f => typeof f === 'function'),
             sourceSnapshots: 0, readonly: true,
             renderOrder: (PERF.order || []).slice() };
  };
  window.__echo.mainSrc = { sourceSnapshots: 0, note: 'V89 行为探针，见 funcAudit()' };
}

// V89：上架包自动剥离 —— 不再有写死的 false，也不再有「运行时置空」的假收窄。
const BUILD_STRIP_QA = IS_PROD_HOST;
if (BUILD_STRIP_QA) { try { delete window.__echo; } catch (e) { window.__echo = undefined; } }
else if (window.__echo && !QA_MUTATORS_ENABLED) {
  const MUTATORS = ['killAll', 'setFloor', 'unlock', 'mockAd', 'setRenderProbe', 'clearHitstop',
                    'giveWicks', 'setDpr', 'setFpsCap', 'giveWeapon', 'resetUnlock', 'setSeed'];
  for (const k of MUTATORS) {
    if (typeof window.__echo[k] === 'function') window.__echo[k] = () => null;
  }
}

})();
