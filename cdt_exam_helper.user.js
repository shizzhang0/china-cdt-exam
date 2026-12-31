// ==UserScript==
// @name         CDT 考试答案标注
// @namespace    local.timothy.china-cdt-exam
// @version      0.3.2
// @description  拦截 startExam 响应（新版 MD5 答案），在考试页高亮正确选项；题序、选项顺序被打乱均不影响
// @author       Timothy
// @license      MIT
// @match        *://*.china-cdt.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

/*
 * 页面结构（实测）：
 *   div.py-2.5.px-3.5
 *     h2                     ← 题干
 *     h3                     ← 题目来源：-
 *     div > ul
 *       li  > span(A) + p(选项内容)
 *
 * 单选题和判断题结构一致，判断题就是 A=正确 / B=错误 两个 li。
 * 页面一次只渲染一道题，靠底部「上一题/下一题」切换。
 */

(function () {
  'use strict';

  // ============ 可调参数 ============
  const URL_HINT = /start_?exam|exam_?start/i; // 接口 URL 特征
  const SNIFF_ALL = true;   // 即使 URL 不匹配，也按响应体内容识别题库
  const DEBUG_URLS = false; // 打开后打印所有请求 URL，用于排查抓不到接口的情况
  const SCAN_INTERVAL = 1200;

  const STORE_KEY = '__cdt_exam_bank__';
  const MD5_TRUE = 'c4ca4238a0b923820dcc509a6f75849b';  // md5("1")
  const MD5_FALSE = 'cfcd208495d565ef66e7dff9f98764da'; // md5("0")
  const TRUE_ALTS = ['正确', '对的', '对', '是', '√', 'true', 't', 'y'];
  const FALSE_ALTS = ['错误', '不对', '错', '否', '×', 'x', 'false', 'f', 'n'];
  const JUDGE_STRICT_SET = new Set([...TRUE_ALTS, ...FALSE_ALTS].map(s => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')));
  const JUDGE_LOOSE_SET = new Set(['正确', '对的', '对', '是', 'true', 't', 'y', '错误', '不对', '错', '否', 'x', 'false', 'f', 'n']);

  const log = (...a) => console.log('%c[CDT]', 'color:#16a34a;font-weight:bold', ...a);

  let bank = []; // [{ id, type, title, ntitle, answerText, answerSig, analysis, targets, noptions, orderedOpts }]
  let enabled = true;
  let panel = null;
  let stats = { found: 0, marked: 0, missed: 0, current: '', analysis: '' };

  // ============ 纯 JS MD5（RFC 1321，零外部依赖） ============
  const MD5_K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  const MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const utf8Encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;

  function toUtf8Bytes(str) {
    if (utf8Encoder) return utf8Encoder.encode(str);
    const bin = unescape(encodeURIComponent(str));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function md5(input) {
    const bytes = toUtf8Bytes(String(input));
    const bitLen = bytes.length * 8;
    const padLen = ((bytes.length + 8) >> 6) + 1;
    const words = new Uint32Array(padLen * 16);

    for (let i = 0; i < bytes.length; i++) {
      words[i >> 2] |= bytes[i] << ((i & 3) * 8);
    }
    words[bytes.length >> 2] |= 0x80 << ((bytes.length & 3) * 8);
    words[words.length - 2] = bitLen >>> 0;
    words[words.length - 1] = Math.floor(bitLen / 0x100000000) >>> 0;

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;

    for (let offset = 0; offset < words.length; offset += 16) {
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) {
          F = (B & C) | (~B & D);
          g = i;
        } else if (i < 32) {
          F = (D & B) | (~D & C);
          g = (5 * i + 1) & 15;
        } else if (i < 48) {
          F = B ^ C ^ D;
          g = (3 * i + 5) & 15;
        } else {
          F = C ^ (B | ~D);
          g = (7 * i) & 15;
        }
        const sum = (A + F + MD5_K[i] + words[offset + g]) >>> 0;
        const s = MD5_S[i];
        A = D;
        D = C;
        C = B;
        B = (B + ((sum << s) | (sum >>> (32 - s)))) >>> 0;
      }
      a0 = (a0 + A) >>> 0;
      b0 = (b0 + B) >>> 0;
      c0 = (c0 + C) >>> 0;
      d0 = (d0 + D) >>> 0;
    }

    const toHex = n => {
      let s = '';
      for (let i = 0; i < 4; i++) s += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
      return s;
    };
    return toHex(a0) + toHex(b0) + toHex(c0) + toHex(d0);
  }

  // ============ 文本归一化 ============
  // 保留符号的轻量归一化（用于选项精确匹配，避免 -5℃ 与 +5℃、0.5 与 5 撞车）
  function normStrict(s) {
    if (s == null) return '';
    return String(s).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  }

  // 全角转半角、只保留中文/字母/数字。
  // 先把 √/× 映射为文字，避免被清洗成空串；"(   )" 与 "（）"、多余空格不影响匹配。
  function norm(s) {
    if (s == null) return '';
    return String(s)
      .normalize('NFKC')
      .replace(/√/g, '正确')
      .replace(/×/g, '错误')
      .toLowerCase()
      .replace(/[^0-9a-z\u4e00-\u9fff]+/g, '');
  }

  // ============ 构建题库（新版 MD5 答案格式） ============
  function resolveChoiceOptions(opts, rawAnswer) {
    const raw = String(rawAnswer || '').trim().toLowerCase();
    if (!raw) return [];

    const tokens = raw.split(/[,，;；\s]+/).filter(Boolean);
    const byMd5 = new Map(opts.map(o => [md5(String(o.id)), o]));

    const matched = [];
    for (const tok of tokens) {
      const o = byMd5.get(tok);
      if (o && !matched.includes(o)) matched.push(o);
    }
    if (matched.length) return matched;

    // 兼容多选题可能对逗号拼接的选项 id 串整体求 MD5（如 md5("id1,id2")）
    if (tokens.length === 1 && /^[0-9a-f]{32}$/.test(raw) && opts.length <= 8) {
      const n = opts.length;
      const byId = [...opts].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const byNum = [...opts].sort((a, b) => String(a.answerNumber || '').localeCompare(String(b.answerNumber || '')));
      const orders = [opts, byId, byNum];

      for (let mask = 1; mask < (1 << n); mask++) {
        for (const seq of orders) {
          const sub = [];
          for (let i = 0; i < n; i++) if (mask & (1 << i)) sub.push(seq[i]);
          if (md5(sub.map(o => o.id).join(',')) === raw) return sub;
        }
      }
    }
    return [];
  }

  function buildBank(payload) {
    const d = payload && payload.data;
    if (!d) return [];

    const list = Array.isArray(d.questions) && d.questions.length
      ? d.questions
      : [].concat(d.singleQuestions || [], d.multiQuestions || [], d.judgeQuestions || []);

    const out = [];
    for (const q of list) {
      const title = String(q.titleContent || '').trim();
      if (!title) continue;
      const type = String(q.quesType);
      const analysis = String(q.titleAnalysis || '').trim();

      // targets:     每个元素代表「一个要高亮的选项」，包含 strict(保留符号) 和 loose(宽松归一化) 两种写法集合
      // answerText:  正确选项的原文，用于展示。
      //              不存 JSON 里的 A/B/C/D——页面会重排选项，原始字母会和页面显示的字母对不上。
      // answerSig:   题型 + 严格归一化的答案集合签名，用于在题库出现完全重复题时判定候选答案是否一致
      // noptions:    全部选项的归一化文字（排序后），题干撞车时用来消歧
      // orderedOpts: 按 JSON answerNumber 排序的选项序列，仅在同题选项文字重复且页面顺序与 JSON 完全一致时兜底消歧
      let targets, answerText, answerSig, noptions = null, orderedOpts = null;

      if (type === '2') {
        // 判断题：answer 是 md5("1") / md5("0")，严格校验避免无答案接口误判为「错误」
        const ans = String(q.answer || '').trim().toLowerCase();
        if (ans !== MD5_TRUE && ans !== MD5_FALSE) continue;
        const isTrue = ans === MD5_TRUE;
        const alts = isTrue ? TRUE_ALTS : FALSE_ALTS;
        targets = [{
          letter: '',
          strict: [...new Set(alts.map(normStrict).filter(Boolean))],
          loose: [...new Set(alts.map(norm).filter(Boolean))],
        }];
        answerText = isTrue ? '正确' : '错误';
        answerSig = `2:${isTrue ? '1' : '0'}`;
      } else {
        // 单选/多选：answer 是选项 id 的 MD5，在 answerList 里按 md5(o.id) 反查选项内容
        const opts = (q.answerList || []).filter(o => String(o.answerContent || '').trim());
        if (!opts.length) continue;

        const matched = resolveChoiceOptions(opts, q.answer);
        if (!matched.length) continue;

        const strictCounts = new Map();
        for (const o of opts) {
          const s = normStrict(o.answerContent);
          strictCounts.set(s, (strictCounts.get(s) || 0) + 1);
        }

        targets = matched.map(o => ({
          letter: String(o.answerNumber || '').trim().toUpperCase(),
          strict: [normStrict(o.answerContent)].filter(Boolean),
          loose: [norm(o.answerContent)].filter(Boolean),
        }));
        answerText = matched.map(o => o.answerContent.trim()).join(' / ');
        answerSig = `${type}:${matched.map(o => {
          const s = normStrict(o.answerContent);
          const l = String(o.answerNumber || '').trim().toUpperCase();
          return (strictCounts.get(s) > 1 && l) ? `${l}=${s}` : s;
        }).sort().join('|')}`;
        noptions = opts.map(o => norm(o.answerContent)).sort().join('|');
        orderedOpts = [...opts]
          .sort((a, b) => String(a.answerNumber || '').localeCompare(String(b.answerNumber || '')))
          .map(o => ({
            letter: String(o.answerNumber || '').trim().toUpperCase(),
            strict: normStrict(o.answerContent),
            text: norm(o.answerContent),
          }));
      }

      out.push({ id: q.id, type, title, ntitle: norm(title), answerText, answerSig, analysis, targets, noptions, orderedOpts });
    }
    return out;
  }

  function onPayload(payload) {
    let next;
    try { next = buildBank(payload); } catch (e) { return; }
    if (!next.length) return;

    bank = next;
    log(`已捕获题库：${bank.length} 题`);
    console.table(bank.map(q => ({
      类型: q.type === '2' ? '判断' : (q.type === '1' ? '多选' : '单选'),
      题目: q.title,
      答案: q.answerText,
    })));

    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(payload)); } catch (e) { /* 配额/隐私模式 */ }

    ensurePanel();
    renderList();
    scheduleScan(0);
  }

  function restore() {
    try {
      const raw = sessionStorage.getItem(STORE_KEY);
      if (!raw) return;
      const b = buildBank(JSON.parse(raw));
      if (b.length) { bank = b; log(`从 sessionStorage 恢复题库：${bank.length} 题`); }
    } catch (e) { /* ignore */ }
  }

  // ============ 网络拦截（document-start，先于页面脚本安装） ============
  function looksLikeBank(text) {
    return typeof text === 'string' && text.length < 5e6 && text.indexOf('"titleContent"') !== -1;
  }

  function hasBankFields(obj) {
    const d = obj && obj.data;
    return !!(d && (d.questions || d.singleQuestions || d.multiQuestions || d.judgeQuestions));
  }

  const _fetch = window.fetch;
  if (typeof _fetch === 'function') {
    window.fetch = function (...args) {
      const p = _fetch.apply(this, args);
      try {
        const req = args[0];
        const url = typeof req === 'string' ? req : (req && req.url) || '';
        if (DEBUG_URLS) log('fetch', url);
        if (URL_HINT.test(url) || SNIFF_ALL) {
          p.then(res => {
            // clone() 保证原始响应体不被消费，页面逻辑不受影响；跳过二进制/媒体响应
            try {
              const ct = (res.headers && res.headers.get('content-type')) || '';
              if (!URL_HINT.test(url) && ct && !/json|text/i.test(ct)) return;
              res.clone().text().then(t => {
                if (!URL_HINT.test(url) && !looksLikeBank(t)) return;
                try { onPayload(JSON.parse(t)); } catch (e) { /* 非 JSON */ }
              }).catch(() => {});
            } catch (e) { /* ignore */ }
          }).catch(() => {});
        }
      } catch (e) { /* ignore */ }
      return p;
    };
  }

  const _open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__cdtUrl = String(url || '');
    return _open.call(this, method, url, ...rest);
  };

  const _send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    const url = this.__cdtUrl || '';
    if (DEBUG_URLS) log('xhr', url);
    if (URL_HINT.test(url) || SNIFF_ALL) {
      this.addEventListener('load', () => {
        try {
          const rt = this.responseType;
          let obj = null;
          if (rt === '' || rt === 'text') {
            const t = this.responseText;
            if (!URL_HINT.test(url) && !looksLikeBank(t)) return;
            obj = JSON.parse(t);
          } else if (rt === 'json') {
            obj = this.response;
            if (!URL_HINT.test(url) && !hasBankFields(obj)) return;
          } else {
            return;
          }
          onPayload(obj);
        } catch (e) { /* ignore */ }
      }, { once: true });
    }
    return _send.apply(this, args);
  };

  // ============ 按页面结构定位题目 ============
  function isVisible(el) {
    if (typeof window.getComputedStyle !== 'function') return true;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const cs = window.getComputedStyle(cur);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    }
    return true;
  }

  // 返回当前 DOM 里所有可见的「题干 + 选项列表」组合
  function findBlocks() {
    const blocks = [];
    for (const ul of document.querySelectorAll('ul')) {
      const lis = Array.prototype.filter.call(ul.children, el => el.tagName === 'LI');
      if (lis.length < 2 || lis.length > 8) continue;

      const opts = lis.map(li => {
        const p = li.querySelector('p');
        const sp = li.querySelector('span');
        const spText = sp ? sp.textContent.trim() : '';
        const letter = /^[A-H]$/i.test(spText) ? spText.toUpperCase() : '';
        const rawText = (p ? p.textContent : li.textContent).trim();
        return {
          li,
          rawText,
          strict: normStrict(rawText),
          text: norm(rawText),
          letter,
        };
      });
      if (!opts.every(o => o.rawText)) continue;
      // 选择题为 li > span(A-H) + p；新版判断题去掉了 A/B 字母圆标，只剩 正确/错误 两项
      const hasLetters = opts.every(o => o.letter);
      const isJudgeLike = opts.length === 2 && opts.every(o =>
        JUDGE_LOOSE_SET.has(o.text) || JUDGE_STRICT_SET.has(o.strict)
      );
      const hasP = lis.every(li => !!li.querySelector('p'));
      if (!hasLetters && !isJudgeLike && !hasP) continue;
      if (!isVisible(ul)) continue;

      // 从 ul 往上找题干 h2
      let root = ul, titleEl = null, hops = 0;
      while (root && hops < 6) {
        titleEl = root.querySelector('h2');
        if (titleEl) break;
        root = root.parentElement;
        hops++;
      }
      if (!titleEl) continue;

      blocks.push({ ntitle: norm(titleEl.textContent), opts });
    }
    return blocks;
  }

  // 校验页面展示的选项顺序是否与 JSON 的 answerNumber 序列逐项一致
  function matchesOptionOrder(q, opts) {
    if (!q.orderedOpts || q.orderedOpts.length !== opts.length) return false;
    return q.orderedOpts.every((qo, i) => {
      const po = opts[i];
      return qo.letter && po.letter === qo.letter && (
        (qo.strict && po.strict === qo.strict) || (qo.text && po.text === qo.text)
      );
    });
  }

  // 题干撞车是真实存在的（完全一致或互为子串）：
  // 先精确匹配 → 再用选项集合消歧 → 再比选项顺序/题干长度 → 仍分不清就放弃。
  // 标错答案比不标更糟，宁可返回 null。
  function matchBank(ntitle, opts) {
    if (!ntitle) return null;

    const exact = bank.filter(q => q.ntitle === ntitle);
    let cands = exact.length
      ? exact
      : bank.filter(q => q.ntitle && (ntitle.includes(q.ntitle) || q.ntitle.includes(ntitle)));
    if (!cands.length) return null;
    if (cands.length === 1) return cands[0];

    // 用页面上的选项集合消歧（判断题选项都是 正确/错误，没有区分度，noptions 为 null）
    const pageOpts = opts.map(o => o.text).sort().join('|');
    const byOpts = cands.filter(q => q.noptions && q.noptions === pageOpts);
    if (byOpts.length === 1) return byOpts[0];
    if (byOpts.length > 1) {
      const byOrder = byOpts.filter(q => matchesOptionOrder(q, opts));
      if (byOrder.length === 1) return byOrder[0];
      cands = byOrder.length > 1 ? byOrder : byOpts;
    }

    // 题干长度最接近的优先；若并列，只有所有候选答案完全一致（重复题）才返回，否则放弃
    const dist = q => Math.abs(q.ntitle.length - ntitle.length);
    const min = Math.min(...cands.map(dist));
    const closest = cands.filter(q => dist(q) === min);
    if (closest.length === 1) return closest[0];
    if (closest.length > 1 && closest.every(q => q.answerSig === closest[0].answerSig)) {
      return closest.find(q => q.analysis) || closest[0];
    }
    return null;
  }

  // 在这道题的选项里找出要高亮的那些 li（每一步都要求唯一命中，含糊就放弃）
  function pickOptions(q, opts) {
    const hits = [];
    for (const t of q.targets) {
      let cands = opts.filter(o => o.strict && t.strict.includes(o.strict));
      if (!cands.length) {
        cands = opts.filter(o => o.text && t.loose.includes(o.text));
      }
      if (!cands.length) {
        cands = opts.filter(o => t.loose.some(a => a && (o.text.includes(a) || a.includes(o.text))));
      }
      // 同题录入了重复选项文字（如 A/D 都是 PDCA）：仅当页面选项顺序与 JSON 逐项一致时，按字母唯一定位
      if (cands.length > 1 && t.letter && matchesOptionOrder(q, opts)) {
        const byLetter = cands.filter(o => o.letter === t.letter);
        if (byLetter.length === 1) cands = byLetter;
      }
      if (cands.length === 1 && !hits.includes(cands[0])) {
        hits.push(cands[0]);
      }
    }
    return hits;
  }

  function highlight(el, label) {
    // Vue 更新选中样式时可能重写 el.className 冲掉 cdt-answer，必须同时检查 class
    if (el.classList.contains('cdt-answer') && el.getAttribute('data-cdt-label') === label) return false;
    el.setAttribute('data-cdt-label', label);
    el.classList.add('cdt-answer');
    return true;
  }

  function clearMarks(keepSet) {
    document.querySelectorAll('.cdt-answer').forEach(el => {
      if (keepSet && keepSet.has(el)) return;
      el.classList.remove('cdt-answer');
      el.removeAttribute('data-cdt-label');
    });
  }

  let scanning = false;
  function scan() {
    if (scanning || !document.body || !enabled || !bank.length) return;
    scanning = true;
    try {
      const blocks = findBlocks();
      const activeHits = new Set();
      let found = 0, marked = 0, missed = 0, current = '', analysis = '';

      for (const b of blocks) {
        const q = matchBank(b.ntitle, b.opts);
        if (!q) { missed++; continue; }
        found++;
        analysis = q.analysis || '';

        const hits = pickOptions(q, b.opts);
        if (!hits.length) {
          missed++;
          current = `答案是「${q.answerText}」，但页面选项没对上`;
          continue;
        }
        // 角标用页面上实际的字母，不用 JSON 里的原始字母（页面会重排选项）
        for (const h of hits) {
          activeHits.add(h.li);
          highlight(h.li, '✅' + (h.letter ? ' ' + h.letter : ''));
        }
        marked += hits.length;

        if (hits.length < q.targets.length) {
          missed++;
          current = `仅匹配 ${hits.length}/${q.targets.length} 项（答案：${q.answerText}）`;
        } else {
          current = hits.map(h => (h.letter ? `${h.letter}　` : '') + (h.rawText || q.answerText)).join(' / ');
        }
      }

      // 切题时 Vue 会复用 li 节点，清掉不在本轮命中集合里的旧高亮
      clearMarks(activeHits);

      stats = { found, marked, missed, current, analysis };
      updatePanel();
    } catch (e) {
      console.warn('[CDT] scan 出错', e);
    } finally {
      scanning = false;
    }
  }

  let timer = null;
  function scheduleScan(delay) {
    clearTimeout(timer);
    timer = setTimeout(scan, delay == null ? 250 : delay);
  }

  // ============ 样式 ============
  // 角标用 ::after + attr() 渲染，不往 DOM 里插文字节点，
  // 避免污染 textContent 影响下一轮匹配。
  function injectCss() {
    if (document.getElementById('cdt-style')) return;
    const s = document.createElement('style');
    s.id = 'cdt-style';
    s.textContent = `
      .cdt-answer {
        outline: 2px solid #16a34a !important;
        outline-offset: 1px;
        background: #dcfce7 !important;
        border-color: #16a34a !important;
      }
      .cdt-answer::after {
        content: attr(data-cdt-label);
        align-self: center;
        margin-left: 8px;
        padding: 1px 6px;
        font: 600 12px/1.6 system-ui, sans-serif;
        color: #fff;
        background: #16a34a;
        border-radius: 3px;
        white-space: nowrap;
        pointer-events: none;
      }
    `;
    (document.head || document.documentElement).appendChild(s);
  }

  // ============ 悬浮面板（Shadow DOM 隔离，面板文字不会被页面扫描误匹配） ============
  function ensurePanel() {
    if (panel || !document.body) return;
    const host = document.createElement('div');
    host.id = 'cdt-panel-host';
    host.style.cssText = 'position:fixed;right:12px;bottom:80px;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .box { width: 300px; font: 13px/1.6 system-ui,-apple-system,"Microsoft YaHei",sans-serif;
               background:#fff; color:#111; border:1px solid #d4d4d8; border-radius:8px;
               box-shadow:0 8px 28px rgba(0,0,0,.18); overflow:hidden; }
        .hd { display:flex; align-items:center; gap:6px; padding:7px 10px; background:#16a34a; color:#fff; cursor:move; }
        .hd.alert { background:#dc2626; }
        .hd b { flex:1; font-weight:600; font-size:13px; }
        .hd button { all:unset; cursor:pointer; padding:0 5px; border-radius:4px; font-size:14px; }
        .hd button:hover { background:rgba(255,255,255,.25); }
        .cur { padding:8px 10px; background:#f0fdf4; border-bottom:1px solid #dcfce7;
               color:#15803d; font-weight:600; font-size:14px; }
        .cur.warn { background:#fffbeb; border-color:#fef3c7; color:#b45309; font-weight:400; font-size:12px; }
        .ana { padding:6px 10px; background:#fafafa; border-bottom:1px solid #e4e4e7;
               color:#52525b; font-size:12px; line-height:1.5; }
        .bd { padding:8px 10px; }
        .st { color:#71717a; font-size:12px; margin-bottom:6px; }
        .row { display:flex; gap:6px; margin-bottom:6px; }
        .row button { all:unset; cursor:pointer; flex:1; text-align:center; padding:4px 0;
                      border:1px solid #d4d4d8; border-radius:5px; font-size:12px; }
        .row button:hover { background:#f4f4f5; }
        input { width:100%; box-sizing:border-box; padding:5px 8px; border:1px solid #d4d4d8;
                border-radius:5px; font:inherit; font-size:12px; margin-bottom:6px; }
        .list { max-height:240px; overflow:auto; }
        .q { padding:5px 0; border-bottom:1px dashed #e4e4e7; font-size:12px; }
        .q .t { color:#3f3f46; }
        .q .a { color:#16a34a; font-weight:600; }
        .hidden { display:none; }
      </style>
      <div class="box">
        <div class="hd"><b>CDT 答案</b>
          <button data-act="toggle" title="开关高亮">👁</button>
          <button data-act="rescan" title="重新扫描">⟳</button>
          <button data-act="fold" title="折叠">–</button>
        </div>
        <div class="cur"></div>
        <div class="ana hidden"></div>
        <div class="bd">
          <div class="st"></div>
          <div class="row">
            <button data-act="toggle">开关高亮</button>
            <button data-act="rescan">重新扫描</button>
          </div>
          <input type="search" placeholder="搜题干关键词…" />
          <div class="list"></div>
        </div>
      </div>
    `;
    document.body.appendChild(host);

    panel = {
      host, shadow,
      hd: shadow.querySelector('.hd'),
      title: shadow.querySelector('.hd b'),
      cur: shadow.querySelector('.cur'),
      ana: shadow.querySelector('.ana'),
      st: shadow.querySelector('.st'),
      bd: shadow.querySelector('.bd'),
      list: shadow.querySelector('.list'),
      search: shadow.querySelector('input'),
    };

    shadow.addEventListener('click', e => {
      const act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
      if (!act) return;
      if (act === 'toggle') {
        enabled = !enabled;
        if (!enabled) clearMarks(); else scheduleScan(0);
        updatePanel();
      } else if (act === 'rescan') {
        scheduleScan(0);
      } else if (act === 'fold') {
        panel.bd.classList.toggle('hidden');
      }
    });

    panel.search.addEventListener('input', renderList);
    dragify(host, shadow.querySelector('.hd'));
    updatePanel();
    renderList();
  }

  function dragify(host, handle) {
    let sx = 0, sy = 0, ox = 0, oy = 0, on = false;
    const isBtn = e => e.target && e.target.closest && e.target.closest('button');
    const start = (x, y) => {
      const r = host.getBoundingClientRect();
      ox = r.left; oy = r.top; sx = x; sy = y; on = true;
      host.style.right = 'auto'; host.style.bottom = 'auto';
      host.style.left = ox + 'px'; host.style.top = oy + 'px';
    };
    const move = (x, y) => {
      if (!on) return;
      host.style.left = (ox + x - sx) + 'px';
      host.style.top = (oy + y - sy) + 'px';
    };
    handle.addEventListener('mousedown', e => { if (isBtn(e)) return; start(e.clientX, e.clientY); e.preventDefault(); });
    window.addEventListener('mousemove', e => move(e.clientX, e.clientY));
    window.addEventListener('mouseup', () => { on = false; });
    // 页面是移动端布局，补上触摸拖动
    handle.addEventListener('touchstart', e => { if (isBtn(e)) return; const t = e.touches[0]; start(t.clientX, t.clientY); }, { passive: true });
    window.addEventListener('touchmove', e => { if (on) { const t = e.touches[0]; move(t.clientX, t.clientY); } }, { passive: true });
    window.addEventListener('touchend', () => { on = false; });
  }

  function updatePanel() {
    if (!panel) return;

    // 屏幕上有题却没标出来（或部分漏标），是最需要立刻发现的状态：标题栏直接变红
    const alert = bank.length > 0 && (stats.missed > 0 || (stats.found > 0 && stats.marked === 0));
    panel.hd.className = alert ? 'hd alert' : 'hd';
    panel.title.textContent = alert ? '⚠ 本题没标全/没标出来' : 'CDT 答案';

    if (!bank.length) {
      panel.cur.className = 'cur warn';
      panel.cur.textContent = '等待 startExam 响应…（点「开始考试」）';
    } else if (stats.current) {
      const warn = stats.missed > 0;
      panel.cur.className = warn ? 'cur warn' : 'cur';
      panel.cur.textContent = (warn ? '' : '本题答案：') + stats.current;
    } else if (stats.missed > 0) {
      panel.cur.className = 'cur warn';
      panel.cur.textContent = '本题未匹配到唯一答案（可能不在题库或撞车）';
    } else {
      panel.cur.className = 'cur warn';
      panel.cur.textContent = '当前屏幕没找到题目（题库已就绪）';
    }

    if (stats.analysis) {
      panel.ana.className = 'ana';
      panel.ana.textContent = '解析：' + stats.analysis;
    } else {
      panel.ana.className = 'ana hidden';
      panel.ana.textContent = '';
    }

    panel.st.textContent = bank.length
      ? `题库 ${bank.length} 题 · 本屏识别 ${stats.found} · 标注 ${stats.marked} · 未匹配 ${stats.missed} · 高亮${enabled ? '开' : '关'}`
      : '';
  }

  function renderList() {
    if (!panel) return;
    const kw = norm(panel.search.value || '');
    const rows = bank.filter(q => !kw || q.ntitle.includes(kw));
    panel.list.innerHTML = rows.map(q =>
      `<div class="q"><div class="t">${esc(q.title)}</div><div class="a">✅ ${esc(q.answerText)}</div></div>`
    ).join('') || '<div class="q">无匹配</div>';
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ============ 启动 ============
  function boot() {
    injectCss();
    ensurePanel();
    if (bank.length) { renderList(); scheduleScan(0); }

    // 只观察结构/文本变化。标注只改 class 和属性，不观察 attributes，因此不会自激循环。
    new MutationObserver(() => scheduleScan())
      .observe(document.body, { childList: true, subtree: true, characterData: true });

    setInterval(() => { if (bank.length && enabled) scheduleScan(0); }, SCAN_INTERVAL);
  }

  restore();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // ============ 手动兜底 ============
  // 万一没拦到接口：F12 复制那段 JSON，控制台执行 cdtLoad(`粘贴的JSON`)
  window.cdtLoad = function (input) {
    onPayload(typeof input === 'string' ? JSON.parse(input) : input);
    return bank.length + ' 题已载入';
  };
  window.cdtScan = () => { scheduleScan(0); return '已触发扫描'; };
  window.cdtBank = () => bank;

  log('已就绪，等待 startExam 响应。手动载入用 cdtLoad(json)');
})();
