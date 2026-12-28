/* 논문 전처리·분석 엔진
 * 형태소 사전: open-korean-text(Okt) 2.1.0의 명사·조사·어미·용언 사전 (Apache-2.0)
 * 명사 추출: 사전 기반 동적계획 분절 + 말뭉치 근거(조사 결합 빈도, soynlp식 응집확률)로 미등록 복합명사 인정
 * 분석: 키워드 빈도, n-gram, TF-IDF, LDA(collapsed Gibbs) 토픽모델링, UMass 일관성
 */
(function (root) {
  'use strict';

  /* ── 기본 설정값 ─────────────────────────────────────────── */
  const DEFAULTS = {
    normalize: [
      ['고교\\s*학점제', '고교학점제'],
      ['(2015|2022)\\s*개정\\s*교육\\s*과정', '$1개정교육과정'],
      ['공동\\s*교육\\s*과정', '공동교육과정'],
      ['교육\\s*과정', '교육과정'],
      ['진로\\s*선택\\s*과목', '진로선택과목'],
      ['선택\\s*과목', '선택과목'],
      ['과목\\s*선택\\s*권', '과목선택권'],
      ['교과\\s*선택\\s*권', '교과선택권'],
      ['최소\\s*성취\\s*수준', '최소성취수준'],
      ['성취\\s*평가\\s*제', '성취평가제'],
      ['특수\\s*교육\\s*대상\\s*자', '특수교육대상자'],
      ['특수\\s*교육', '특수교육'],
      ['특수\\s*학급', '특수학급'],
      ['특수\\s*학교', '특수학교'],
      ['선도\\s*학교', '선도학교'],
      ['연구\\s*학교', '연구학교'],
      ['학생부\\s*종합\\s*전형', '학생부종합전형'],
      ['텍스트\\s*마이닝', '텍스트마이닝'],
      ['토픽\\s*모델링', '토픽모델링'],
    ],
    userDict: ['고교학점제', '2015개정교육과정', '2022개정교육과정', '공동교육과정', '최소성취수준',
      '성취평가제', '진로선택과목', '과목선택권', '교과선택권', '특수교육대상자', '학생부종합전형',
      '일반고', '일반계', '특성화고', '직업계고', '선도학교', '연구학교', '텍스트마이닝', '토픽모델링'],
    stopwords: [
      // 연구 절차·보고 상투어
      '연구', '분석', '결과', '목적', '대상', '방법', '실시', '도출', '제시', '확인', '수행', '논의', '결론',
      '시사점', '시사', '제언', '파악', '수집', '자료', '탐색', '검토', '활용', '본고', '논문', '고찰', '선행',
      // 형식명사·기능어
      '이후', '이전', '이상', '이하', '경우', '정도', '부분', '해당', '사용', '진행', '차원', '전반', '각각',
      '측면', '바탕', '토대', '기반', '관련', '가능', '고려', '주요', '필요', '다양', '중심', '다음', '하나',
      '가지', '이번', '모두', '우리', '가능성', '필요성', '중요', '구체', '최근', '현재', '향후', '일부',
      '첫째', '둘째', '셋째', '넷째', '다섯째', '마지막', '자신', '때문', '사이', '동안', '이용', '비롯', '뚜렷', '무엇', '가장', '절대', '매우', '특히',
    ],
    keepOne: ['삶', '질'],
    minEvidence: 2,
    cohesion: 0.4,
    includeLatin: false,
  };

  // 사전에는 명사로 올라 있지만 학술 문장에서는 거의 기능어로 쓰이는 말
  const EXTRA_RISKY = ['통해', '대한', '위해', '위한', '따라', '따른', '관한', '의한', '통한', '대해', '인한',
    '이러', '그러', '어떠', '이와', '그와', '보다', '아니', '이루', '나타', '가지', '드러', '이를',
    '대하', '위하', '통하', '관하', '의하', '인하', '따르', '나아가', '아가'];
  // 명사 뒤에 붙어 새 명사를 만드는 접미사 (전문+성, 활성+화, 맞춤+형)
  const DERIV = ['성', '화', '형', '력', '감', '율', '률', '도', '제', '권'];
  // 미등록어가 이 글자로 끝나면 용언 활용형 조각으로 보고 버림 (분석하, 방법으)
  const BAD_END = new Set(['하', '되', '으', '히', '게', '며', '여', '어', '아', '워', '와', '져', '쳐', '해', '시']);

  // 명사 뒤 '하다/되다/있다' 활용: 첫 음절(축약형 포함) 뒤가 어미·조사이거나 비어 있어야 함
  const HADA_HEAD = ['하', '되', '시키', '받', '당하', '있', '없', '한', '할', '함', '해', '했', '된', '될', '됨', '돼', '됐',
    '시킨', '시킬', '시켜', '시켰', '받은', '받는', '받을', '있는', '있을', '있었', '없는', '없을', '없었'];
  const RE_JEOK = /^적(인|으로|이다|이며|이고|이|임|이지|이었|일|으로서|으로써|이라|이란)?$/;
  const RE_COPULA = /^(이다|이며|이고|이나|인|일|임|입니다|이었다|이었으며|이었고|이라는|이라고|이란|이므로|이지만|이자|이든|이어서|임을|임에|임이|인데|인지|이라|이었던)$/;
  const EXTRA_JOSA = ['로서', '으로서', '로써', '으로써', '부터', '에서부터', '에게서', '로부터', '으로부터', '처럼', '만큼',
    '마저', '조차', '밖에', '뿐', '같이', '대로', '마다', '씩', '에서의', '으로의', '로의', '과의', '와의', '에의', '만의', '까지의'];
  const RE_PAST = /^(았|었|였|겠|셨|시었)/;
  const RE_SENT = /(?<=[.!?。])\s+|[\r\n]+/;
  const RE_HANGUL = /[가-힣]+/g;

  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function clean(t) {
    t = t == null ? '' : String(t);
    t = t.replace(/[\u200b-\u200f\ufeff\u00a0]/g, ' ');
    return t.replace(/\s+/g, ' ').trim();
  }

  /* ── 전처리기 ─────────────────────────────────────────────── */
  function Preprocessor(dict, opts) {
    opts = Object.assign({}, DEFAULTS, opts || {});
    this.opts = opts;
    this.NOUN = new Set(dict.nouns);
    this.JOSA = new Set(dict.josa.concat(EXTRA_JOSA));
    this.EOMI = new Set(dict.eomi);
    this.AMBIG = new Set(dict.josa.filter(j => this.EOMI.has(j)));
    this.RISKY = new Set(dict.risky.concat(EXTRA_RISKY));
    this.USER = new Set(opts.userDict.filter(Boolean));
    this.STOP = new Set(opts.stopwords.filter(Boolean));
    this.KEEP = new Set(opts.keepOne.filter(Boolean));
    const users = [...this.USER].sort((a, b) => b.length - a.length).map(escapeRe);
    this.userRe = users.length ? new RegExp(users.join('|'), 'g') : null;
    this.normRules = [];
    this.normErrors = [];
    for (const [p, r] of opts.normalize) {
      try { this.normRules.push([new RegExp(p, 'g'), r]); } catch (e) { this.normErrors.push(p); }
    }
    this.stats = new Map();   // L → {n, pos, neg, bare}
    this.memo = new Map();
    this.why = new Map();     // 인정 근거(미등록어)
  }

  Preprocessor.prototype.normalize = function (t) {
    t = clean(t);
    for (const [re, r] of this.normRules) t = t.replace(re, r);
    return t;
  };

  // 어절 → 단위 목록 [{u:'사용자사전어'} | {p:'한글 조각'} | {l:'LATIN'}]
  Preprocessor.prototype.units = function (eojeol) {
    const out = [];
    const pushPieces = s => {
      if (!s) return;
      if (this.opts.includeLatin) {
        const lat = s.match(/[A-Za-z]{2,}/g);
        if (lat) for (const w of lat) if (/^[A-Z0-9]+$/.test(w)) out.push({ l: w });
      }
      const m = s.match(RE_HANGUL);
      if (m) for (const p of m) out.push({ p });
    };
    if (this.userRe) {
      let last = 0;
      this.userRe.lastIndex = 0;
      let m;
      while ((m = this.userRe.exec(eojeol))) {
        pushPieces(eojeol.slice(last, m.index));
        out.push({ u: m[0] });
        last = m.index + m[0].length;
      }
      pushPieces(eojeol.slice(last));
    } else pushPieces(eojeol);
    return out;
  };

  // 문서 필드 → 문장 → 어절 → 단위
  Preprocessor.prototype.segmentField = function (text, kind) {
    const t = this.normalize(text);
    if (!t) return [];
    let sents;
    if (kind === 'keywords') sents = t.split(/[,;/·|]+/);
    else if (kind === 'title') sents = [t];
    else sents = t.split(RE_SENT);
    return sents.map(s => s.split(/[\s()[\]{}<>"'“”‘’「」『』:,·…~\-–—=+*/\\]+/)
      .filter(Boolean).map(e => this.units(e)));
  };

  // 말뭉치 L-R 통계 (위키독스 02-10 soynlp의 L/R 분해 아이디어)
  Preprocessor.prototype.addStats = function (piece, inKeyword) {
    const n = Math.min(piece.length, 12);
    for (let i = 1; i <= n; i++) {
      const L = piece.slice(0, i), R = piece.slice(i);
      let s = this.stats.get(L);
      if (!s) { s = { n: 0, pos: 0, neg: 0, bare: 0, josa: 0, nx: {} }; this.stats.set(L, s); }
      s.n++;
      if (!R) { s.bare++; if (inKeyword) { s.pos++; s.josa++; } continue; }
      s.nx[R[0]] = (s.nx[R[0]] || 0) + 1;
      if (this.AMBIG.has(R)) { s.pos += 0.5; s.neg += 0.5; s.josa += 0.5; }
      else if (this.JOSA.has(R) || RE_COPULA.test(R)) { s.pos++; s.josa++; }
      else if (this.isHada(R) || RE_JEOK.test(R)) s.pos++;
      else if (this.EOMI.has(R) || RE_PAST.test(R)) s.neg++;
    }
  };

  Preprocessor.prototype.isHada = function (R) {
    for (const h of HADA_HEAD) {
      if (!R.startsWith(h)) continue;
      const rest = R.slice(h.length);
      if (!rest || this.EOMI.has(rest) || this.JOSA.has(rest) || RE_PAST.test(rest) || /^(여|였)/.test(rest)) return true;
    }
    return false;
  };

  Preprocessor.prototype.validTail = function (R) {
    if (!R) return true;
    if (this.JOSA.has(R) || RE_COPULA.test(R) || this.isHada(R) || RE_JEOK.test(R)) return true;
    if (R[0] === '들') return this.validTail(R.slice(1));
    return false;
  };

  // 사전 명사만으로 완전히 나뉘는지
  Preprocessor.prototype.splitsIntoDictNouns = function (w) {
    const n = w.length, ok = new Array(n + 1).fill(false);
    ok[0] = true;
    for (let i = 1; i <= n; i++) for (let j = 0; j < i; j++) {
      if (ok[j] && this.NOUN.has(w.slice(j, i)) && !this.RISKY.has(w.slice(j, i))) { ok[i] = true; break; }
    }
    return ok[n];
  };

  Preprocessor.prototype.cohesion = function (w) {
    const a = this.stats.get(w[0]), b = this.stats.get(w);
    if (!a || !b || w.length < 2) return 0;
    return Math.pow(b.n / a.n, 1 / (w.length - 1));
  };

  Preprocessor.prototype.isNoun = function (w) {
    if (this.memo.has(w)) return this.memo.get(w);
    let r = false;
    const o = this.opts;
    if (this.USER.has(w)) r = true;
    else if (w.length === 1) r = this.NOUN.has(w);
    else if (this.NOUN.has(w) && !this.RISKY.has(w)) r = true;
    else {
      const s = this.stats.get(w);
      const ratio = s && s.pos + s.neg > 0 ? s.pos / (s.pos + s.neg) : 0;
      // 뒤 글자가 거의 늘 같으면(패러다+임) 더 긴 단어의 앞부분일 뿐이므로 제외 (soynlp 브랜칭 엔트로피 아이디어)
      const truncated = s && s.n >= 3 && Math.max(0, ...Object.values(s.nx)) / s.n >= 0.9;
      const evidenced = s && !truncated && s.pos >= o.minEvidence && ratio >= 0.6;
      if (this.RISKY.has(w)) {
        // 중의어는 조사가 실제로 붙은 근거만 인정 (어떠+한, 이러+한 같은 우연한 일치 배제)
        r = !!(s && s.josa >= o.minEvidence && s.josa / (s.josa + s.neg) >= 0.6);
        if (r) this.why.set(w, { kind: '중의어(조사 결합 근거)', s, ratio });
      } else if (evidenced && !w.endsWith('들')) {
        // 명사+조사가 붙은 꼴(교육과, 연구에)은 새 단어로 보지 않음
        let glued = false;
        for (let k = 1; k <= 3 && k < w.length - 1; k++) {
          const head = w.slice(0, -k), tail = w.slice(-k);
          if (this.validTail(tail) && head.length >= 2 && this.isNoun(head)) { glued = true; break; }
        }
        if (!glued) {
          const last = w[w.length - 1], head = w.slice(0, -1);
          if (DERIV.includes(last) && head.length >= 2 && this.NOUN.has(head)) {
            r = true;
            this.why.set(w, { kind: '명사+파생접미사', s, ratio, coh: this.cohesion(w) });
          } else if (this.splitsIntoDictNouns(w)) {
            const c = this.cohesion(w);
            r = w.length >= 3 && c >= o.cohesion;
            if (r) this.why.set(w, { kind: '복합명사(응집확률)', s, ratio, coh: c });
          } else if (!BAD_END.has(last)) {
            r = true;
            this.why.set(w, { kind: '미등록어(조사 결합 근거)', s, ratio, coh: this.cohesion(w) });
          }
        }
      }
    }
    this.memo.set(w, r);
    return r;
  };

  // 한글 조각 → 명사열
  // 목적: 명사 수 최소(긴 명사 우선) → 2음절 이상 명사가 덮는 글자 수 최대 → 앞 명사가 긴 쪽
  Preprocessor.prototype.weight = function (w) {
    return w.length >= 2 || this.USER.has(w) || this.KEEP.has(w) ? w.length : 0;
  };
  function better(c, b) {
    if (!b) return true;
    if (c.cnt !== b.cnt) return c.cnt < b.cnt;
    if (c.cover !== b.cover) return c.cover > b.cover;
    for (let i = 0; i < Math.min(c.seq.length, b.seq.length); i++) {
      if (c.seq[i].length !== b.seq[i].length) return c.seq[i].length > b.seq[i].length;
    }
    return false;
  }
  // 중의어(절대, 가장)는 뒤에 다른 명사가 이어지는 복합어 안에서만 명사로 씀 (절대+평가)
  Preprocessor.prototype.parse = function (piece) {
    const n = piece.length;
    const best = new Array(n + 1).fill(null);
    best[0] = { cover: 0, cnt: 0, seq: [], open: false };
    for (let i = 0; i < n; i++) {
      if (!best[i]) continue;
      for (let j = i + 1; j <= Math.min(n, i + 14); j++) {
        const w = piece.slice(i, j);
        const strict = this.isNoun(w);
        const loose = !strict && w.length >= 2 && this.NOUN.has(w);
        if (!strict && !loose) continue;
        const c = { cover: best[i].cover + this.weight(w), cnt: best[i].cnt + 1, seq: best[i].seq.concat(w), open: loose };
        if (better(c, best[j])) best[j] = c;
      }
    }
    let pick = null;
    for (let i = n; i >= 1; i--) {
      const b = best[i];
      if (!b || b.open || !this.validTail(piece.slice(i))) continue;
      if (better(b, pick)) pick = b;
    }
    return pick;
  };

  Preprocessor.prototype.nounsOf = function (piece) {
    let pick = this.parse(piece);
    if (!pick) {
      // 앞부분이 사전에 없는 말(지필+평가)이면 그 부분만 버리고 나머지를 분석
      for (let k = 1; k <= Math.min(3, piece.length - 2); k++) {
        const p = this.parse(piece.slice(k));
        if (p && p.seq.some(w => w.length >= 2)) return p.seq;
      }
      return [];
    }
    // 홀로 쓰인 '1음절 명사+조사'(간의, 교의, 대로)는 명사 하나로 보지 않음
    if (pick.seq.length === 1 && piece === pick.seq[0] && piece.length === 2 && !this.USER.has(piece)
        && this.NOUN.has(piece[0]) && this.JOSA.has(piece[1])) {
      const st = this.stats.get(piece);
      if (!st || st.josa < 1) return [piece[0]];   // 이 말뭉치에서 조사가 한 번도 붙지 않은 경우만
    }
    return pick.seq;
  };

  Preprocessor.prototype.keep = function (w) {
    if (this.STOP.has(w)) return false;
    if (this.JOSA.has(w) && !this.USER.has(w)) return false;  // 부터, 로서처럼 조사와 같은 꼴
    if (this.EOMI.has(w) && !this.USER.has(w) && !this.KEEP.has(w)) {   // 도록, 면서처럼 어미와 같은 꼴
      const st = this.stats.get(w);
      if (!st || st.josa < this.opts.minEvidence) return false;
    }
    if (w.length === 1 && !this.KEEP.has(w) && !this.USER.has(w)) return false;
    return true;
  };

  /* docs: [{title, keywords, abstract, year, journal, extra?}]
   * fields: {title:bool, keywords:bool, abstract:bool} */
  Preprocessor.prototype.run = function (docs, fields) {
    fields = fields || { title: true, keywords: true, abstract: true };
    const kinds = ['title', 'keywords', 'abstract'].filter(k => fields[k]);
    const seg = docs.map(d => {
      const o = {};
      for (const k of kinds) o[k] = this.segmentField(d[k], k);
      return o;
    });
    // 1차: 말뭉치 통계
    for (const d of seg) for (const k of kinds) for (const sent of d[k]) for (const e of sent) {
      const first = e.find(u => u.p !== undefined);
      for (const u of e) if (u.p) this.addStats(u.p, k === 'keywords' && e.length === 1 && u === first);
    }
    // 2차: 명사 추출
    const out = seg.map((d, i) => {
      const fieldsOut = {}, sentences = [];
      let all = [];
      for (const k of kinds) {
        const toks = [];
        for (const sent of d[k]) {
          const st = [];
          for (const e of sent) for (const u of e) {
            if (u.u) st.push(u.u);
            else if (u.l) st.push(u.l);
            else for (const w of this.nounsOf(u.p)) st.push(w);
          }
          const kept = st.filter(w => this.keep(w));
          if (kept.length) sentences.push(kept);
          toks.push(...kept);
        }
        fieldsOut[k] = toks;
        all = all.concat(toks);
      }
      return { i, fields: fieldsOut, sentences, tokens: all };
    });
    return out;
  };

  Preprocessor.prototype.discovered = function () {
    const rows = [];
    for (const [w, v] of this.why) {
      if (!this.memo.get(w)) continue;
      rows.push({ word: w, kind: v.kind, n: v.s.n, pos: v.s.pos, neg: v.s.neg, ratio: v.ratio, coh: v.coh == null ? null : v.coh });
    }
    rows.sort((a, b) => b.n - a.n);
    return rows;
  };

  /* ── 분석 ─────────────────────────────────────────────────── */
  function frequency(docsTok) {
    const tf = new Map(), df = new Map();
    for (const d of docsTok) {
      for (const w of d.tokens) tf.set(w, (tf.get(w) || 0) + 1);
      for (const w of new Set(d.tokens)) df.set(w, (df.get(w) || 0) + 1);
    }
    const total = [...tf.values()].reduce((a, b) => a + b, 0);
    return [...tf].map(([w, c]) => ({ word: w, tf: c, df: df.get(w), share: c / total }))
      .sort((a, b) => b.tf - a.tf || b.df - a.df || a.word.localeCompare(b.word));
  }

  function ngrams(docsTok, n) {
    const tf = new Map(), df = new Map();
    for (const d of docsTok) {
      const seen = new Set();
      for (const s of d.sentences) for (let i = 0; i + n <= s.length; i++) {
        const g = s.slice(i, i + n);
        if (new Set(g).size < n) continue;  // 같은 단어 반복은 제외
        const key = g.join(' ');
        tf.set(key, (tf.get(key) || 0) + 1);
        seen.add(key);
      }
      for (const k of seen) df.set(k, (df.get(k) || 0) + 1);
    }
    return [...tf].map(([g, c]) => ({ gram: g, tf: c, df: df.get(g) }))
      .sort((a, b) => b.tf - a.tf || b.df - a.df || a.gram.localeCompare(b.gram));
  }

  // scikit-learn TfidfVectorizer 기본값과 같은 계산: tf × (ln((1+N)/(1+df))+1), 문서별 L2 정규화
  function tfidf(docsTok, topPerDoc) {
    const N = docsTok.length, df = new Map(), tfTot = new Map();
    for (const d of docsTok) {
      for (const w of new Set(d.tokens)) df.set(w, (df.get(w) || 0) + 1);
      for (const w of d.tokens) tfTot.set(w, (tfTot.get(w) || 0) + 1);
    }
    const idf = new Map([...df].map(([w, c]) => [w, Math.log((1 + N) / (1 + c)) + 1]));
    const sum = new Map(), perDoc = [];
    for (const d of docsTok) {
      const tf = new Map();
      for (const w of d.tokens) tf.set(w, (tf.get(w) || 0) + 1);
      const v = [...tf].map(([w, c]) => [w, c * idf.get(w)]);
      const norm = Math.sqrt(v.reduce((a, [, x]) => a + x * x, 0)) || 1;
      const vn = v.map(([w, x]) => [w, x / norm]);
      for (const [w, x] of vn) sum.set(w, (sum.get(w) || 0) + x);
      vn.sort((a, b) => b[1] - a[1]);
      perDoc.push(vn.slice(0, topPerDoc || 5));
    }
    const terms = [...sum].map(([w, s]) => ({ word: w, tf: tfTot.get(w), df: df.get(w), idf: idf.get(w), sum: s, mean: s / N }))
      .sort((a, b) => b.sum - a.sum);
    return { terms, perDoc };
  }

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // LDA용 어휘: 최소 문서빈도 이상, 문서 비율 상한 이하
  function ldaCorpus(docsTok, minDf, maxDfRatio) {
    const N = docsTok.length, df = new Map();
    for (const d of docsTok) for (const w of new Set(d.tokens)) df.set(w, (df.get(w) || 0) + 1);
    const vocab = [...df].filter(([, c]) => c >= minDf && c / N <= maxDfRatio).map(([w]) => w).sort();
    const id = new Map(vocab.map((w, i) => [w, i]));
    const removedHigh = [...df].filter(([, c]) => c / N > maxDfRatio).map(([w, c]) => ({ word: w, df: c }))
      .sort((a, b) => b.df - a.df);
    const docs = docsTok.map(d => d.tokens.filter(w => id.has(w)).map(w => id.get(w)));
    return { vocab, docs, removedHigh, df };
  }

  // collapsed Gibbs sampling (Griffiths & Steyvers 2004)
  async function lda(corpus, K, opt) {
    opt = Object.assign({ iters: 500, alpha: 50 / K, beta: 0.01, seed: 42, onProgress: null }, opt || {});
    const { vocab, docs } = corpus, V = vocab.length, D = docs.length;
    const rand = rng(opt.seed);
    const nw = new Int32Array(V * K), nd = new Int32Array(D * K), nwsum = new Int32Array(K), ndsum = new Int32Array(D);
    const z = docs.map(d => new Int32Array(d.length));
    for (let m = 0; m < D; m++) for (let n = 0; n < docs[m].length; n++) {
      const k = Math.floor(rand() * K), w = docs[m][n];
      z[m][n] = k; nw[w * K + k]++; nd[m * K + k]++; nwsum[k]++; ndsum[m]++;
    }
    const p = new Float64Array(K), Vb = V * opt.beta;
    for (let it = 0; it < opt.iters; it++) {
      for (let m = 0; m < D; m++) {
        const dm = docs[m], zm = z[m];
        for (let n = 0; n < dm.length; n++) {
          const w = dm[n]; let k = zm[n];
          nw[w * K + k]--; nd[m * K + k]--; nwsum[k]--;
          let acc = 0;
          for (let t = 0; t < K; t++) {
            acc += (nw[w * K + t] + opt.beta) / (nwsum[t] + Vb) * (nd[m * K + t] + opt.alpha);
            p[t] = acc;
          }
          const u = rand() * acc;
          k = 0; while (p[k] < u) k++;
          zm[n] = k; nw[w * K + k]++; nd[m * K + k]++; nwsum[k]++;
        }
      }
      if (opt.onProgress && (it % 25 === 24 || it === opt.iters - 1)) await opt.onProgress((it + 1) / opt.iters);
    }
    const phi = [], theta = [];
    for (let k = 0; k < K; k++) {
      const row = new Float64Array(V);
      for (let w = 0; w < V; w++) row[w] = (nw[w * K + k] + opt.beta) / (nwsum[k] + Vb);
      phi.push(row);
    }
    for (let m = 0; m < D; m++) {
      const row = new Float64Array(K);
      for (let k = 0; k < K; k++) row[k] = (nd[m * K + k] + opt.alpha) / (ndsum[m] + K * opt.alpha);
      theta.push(row);
    }
    const tokensPerTopic = Array.from(nwsum);
    return { K, phi, theta, vocab, tokensPerTopic, params: { iters: opt.iters, alpha: opt.alpha, beta: opt.beta, seed: opt.seed } };
  }

  function topWords(model, k, n) {
    const row = model.phi[k];
    return [...row.keys()].sort((a, b) => row[b] - row[a]).slice(0, n).map(i => ({ word: model.vocab[i], p: row[i] }));
  }

  // UMass 일관성: 상위 단어쌍의 문서 동시출현 기반 (0에 가까울수록 좋음)
  function umass(model, corpus, n) {
    const docSets = corpus.docs.map(d => new Set(d));
    const D1 = w => docSets.reduce((a, s) => a + (s.has(w) ? 1 : 0), 0);
    const D2 = (a, b) => docSets.reduce((x, s) => x + (s.has(a) && s.has(b) ? 1 : 0), 0);
    const per = [];
    for (let k = 0; k < model.K; k++) {
      const row = model.phi[k];
      const top = [...row.keys()].sort((a, b) => row[b] - row[a]).slice(0, n);
      let s = 0, c = 0;
      for (let i = 1; i < top.length; i++) for (let j = 0; j < i; j++) {
        s += Math.log((D2(top[i], top[j]) + 1) / Math.max(1, D1(top[j]))); c++;
      }
      per.push(c ? s / c : 0);
    }
    return { per, mean: per.reduce((a, b) => a + b, 0) / per.length };
  }

  const NLP = { DEFAULTS, Preprocessor, frequency, ngrams, tfidf, ldaCorpus, lda, topWords, umass, clean };
  root.NLP = NLP;
  if (typeof module !== 'undefined' && module.exports) module.exports = NLP;
})(typeof window !== 'undefined' ? window : globalThis);
