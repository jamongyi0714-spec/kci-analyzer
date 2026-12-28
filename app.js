{
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => Number(n).toLocaleString('ko-KR');
  const pct = (x, d = 1) => (x * 100).toFixed(d) + '%';
  const tick = () => new Promise(r => setTimeout(r, 0));
  // 받침 유무에 따라 이/가
  const josa = w => { const c = w.charCodeAt(w.length - 1); return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '이' : '가'; };

  const S = { dict: null, fileName: '', headers: [], rows: [], map: {}, docs: [], pp: null, res: null, opts: null,
    freq: [], ng2: [], ng3: [], tf: null, corpus: null, model: null, umass: null, kcomp: null, ran: null };
  let downloads = null;

  const status = m => { $('status').textContent = m || ''; };

  /* ── 설정 입력란 ─────────────────────────────────────────── */
  function fillDefaults() {
    const D = NLP.DEFAULTS;
    $('userDict').value = D.userDict.join('\n');
    $('stopwords').value = D.stopwords.join('\n');
    $('normRules').value = D.normalize.map(([p, r]) => p + ' => ' + r).join('\n');
    $('keepOne').value = D.keepOne.join(', ');
    $('minEv').value = D.minEvidence;
    $('coh').value = D.cohesion;
  }
  const lines = id => $(id).value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  function readOpts() {
    const normalize = [];
    for (const l of lines('normRules')) {
      const i = l.indexOf('=>');
      if (i > 0) normalize.push([l.slice(0, i).trim(), l.slice(i + 2).trim()]);
    }
    return {
      normalize,
      userDict: lines('userDict'),
      stopwords: lines('stopwords'),
      keepOne: $('keepOne').value.split(/[,\s]+/).map(s => s.trim()).filter(Boolean),
      minEvidence: Math.max(1, +$('minEv').value || 2),
      cohesion: Math.min(1, Math.max(0, +$('coh').value || 0)),
      includeLatin: $('useLatin').checked,
      fields: { title: $('useTitle').checked, keywords: $('useKw').checked, abstract: $('useAbs').checked },
    };
  }

  /* ── 데이터 읽기와 열 지정 ────────────────────────────────── */
  const KNOWN = /논문명|제목|title|초록|abstract|키워드|주제어|keyword|발행연도|연도|년도|year|학술지|journal|본문|내용/i;
  function headerRow(aoa) {
    for (let r = 0; r < Math.min(10, aoa.length); r++) {
      if (aoa[r].filter(c => typeof c === 'string' && KNOWN.test(c)).length >= 2) return r;
    }
    return 0;
  }
  function colStats(i) {
    let n = 0, han = 0, len = 0, yr = 0;
    for (const r of S.rows.slice(0, 80)) {
      const v = String(r[i] == null ? '' : r[i]).trim();
      if (!v) continue;
      n++; len += v.length;
      if (/[가-힣]/.test(v)) han++;
      if (/^(19|20)\d{2}$/.test(v) || /^(19|20)\d{2}[-./]/.test(v)) yr++;
    }
    return { n, han: n ? han / n : 0, len: n ? len / n : 0, yr: n ? yr / n : 0 };
  }
  function autoMap() {
    const H = S.headers;
    const find = (re, not) => H.findIndex(h => re.test(h) && !(not && not.test(h)));
    const EN = /영어|영문|english|eng/i;
    const st = H.map((_, i) => colStats(i));
    let title = find(/논문명|제목|title/i, EN);
    let kw = find(/저자키워드|키워드|주제어|keyword|subject/i, EN);
    let abs = find(/초록|abstract|본문|내용|text/i, EN);
    let year = find(/발행연도|연도|년도|year/i);
    let jour = find(/학술지|journal|저널|간행물/i, EN);
    if (abs < 0) {   // 한글 비율이 높고 가장 긴 열
      let best = -1;
      st.forEach((s, i) => { if (i !== title && s.han > 0.3 && (best < 0 || s.len > st[best].len)) best = i; });
      abs = best;
    }
    if (title < 0) {
      let best = -1;
      st.forEach((s, i) => { if (i !== abs && s.han > 0.5 && s.len >= 8 && s.len <= 200 && (best < 0 || s.han > st[best].han)) best = i; });
      title = best;
    }
    if (year < 0) year = st.findIndex(s => s.yr > 0.8);
    S.map = { title, kw, abs, year, jour };
  }
  function fillMapSelects() {
    const opts = '<option value="-1">(없음)</option>' + S.headers.map((h, i) => `<option value="${i}">${esc(h || '열 ' + (i + 1))}</option>`).join('');
    for (const [id, k] of [['mTitle', 'title'], ['mKw', 'kw'], ['mAbs', 'abs'], ['mYear', 'year'], ['mJour', 'jour']]) {
      $(id).innerHTML = opts;
      $(id).value = String(S.map[k]);
    }
  }
  function readMap() {
    S.map = { title: +$('mTitle').value, kw: +$('mKw').value, abs: +$('mAbs').value, year: +$('mYear').value, jour: +$('mJour').value };
  }
  function parseYear(v) {
    const m = String(v == null ? '' : v).match(/(19|20)\d{2}/);
    return m ? +m[0] : '';
  }
  function buildDocs() {
    const m = S.map, g = (r, i) => (i >= 0 ? NLP.clean(r[i]) : '');
    let n = 0;
    S.docs = [];
    for (const r of S.rows) {
      const abstract = g(r, m.abs);
      const d = { title: g(r, m.title), keywords: g(r, m.kw), abstract: /[가-힣]/.test(abstract) ? abstract : '',
        absForeign: !!abstract && !/[가-힣]/.test(abstract), year: m.year >= 0 ? parseYear(r[m.year]) : '', journal: g(r, m.jour) };
      if (!d.title && !d.keywords && !d.abstract) continue;
      d.no = ++n;
      S.docs.push(d);
    }
  }
  function setData(name, aoa) {
    const h = headerRow(aoa);
    S.fileName = name;
    S.headers = aoa[h].map(c => String(c == null ? '' : c).trim());
    S.rows = aoa.slice(h + 1).filter(r => r.some(c => String(c == null ? '' : c).trim()));
    autoMap();
    fillMapSelects();
    $('fileInfo').textContent = `${name} · ${fmt(S.rows.length)}행 · 열 ${S.headers.length}개`;
    $('runBtn').disabled = false;
  }
  async function readFile(file) {
    if (!window.XLSX) { status('엑셀 읽기 도구를 불러오지 못했습니다. 새로고침해 주세요.'); return; }
    status(`${file.name} 읽는 중…`);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', codepage: 949 });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
      if (!aoa.length) throw new Error('빈 시트');
      setData(file.name, aoa);
      await runAll();
    } catch (e) {
      status('파일을 읽지 못했습니다: ' + (e.message || e));
    }
  }
  async function loadSample() {
    status('예시 데이터를 불러오는 중…');
    const s = await (await fetch('sample.json')).json();
    setData('예시: KCI 고교학점제 논문 256편', [s.columns].concat(s.rows));
    await runAll();
  }

  /* ── 분석 실행 ────────────────────────────────────────────── */
  async function runAll() {
    readMap();
    if (S.map.title < 0 && S.map.abs < 0 && S.map.kw < 0) { status('제목·키워드·초록 열 중 하나는 골라야 합니다.'); return; }
    buildDocs();
    if (!S.dict && S.dictReady) S.dict = await S.dictReady;
    if (!S.docs.length) { status('분석할 행이 없습니다. 열 지정을 확인하세요.'); return; }
    $('runBtn').disabled = true;
    const my = S.seq = (S.seq || 0) + 1;   // 새 파일이 올라오면 이전 분석은 조용히 멈춤
    status('형태소 분석 중…');
    await tick();
    if (my !== S.seq) return;
    const t0 = performance.now();
    S.opts = readOpts();
    S.pp = new NLP.Preprocessor(S.dict, S.opts);
    S.res = S.pp.run(S.docs, S.opts.fields);
    S.freq = NLP.frequency(S.res);
    S.ng2 = NLP.ngrams(S.res, 2);
    S.ng3 = NLP.ngrams(S.res, 3);
    S.tf = NLP.tfidf(S.res, 5);
    S.ran = new Date();
    S.kcomp = null;
    const ms = Math.round(performance.now() - t0);
    renderSummary();
    renderPre();
    renderFreq();
    renderNgram();
    renderTfidf();
    setCloudDefaults();
    renderMethod();
    $('runInfo').textContent = `전처리·빈도·n-gram·TF-IDF ${fmt(ms)}ms`;
    $('kBox').hidden = true;
    await runTopic(my);
    if (my !== S.seq) return;
    await drawCloud();
    if (my !== S.seq) return;
    $('runBtn').disabled = false;
    $('xlsxBtn').disabled = false;
    status(S.pp.normErrors.length ? '정규식으로 읽지 못한 규칙: ' + S.pp.normErrors.join(', ') : '');
  }

  /* ── 공통 그리기 ──────────────────────────────────────────── */
  function bars(el, items, label, value) {
    const max = Math.max(1, ...items.map(value));
    el.innerHTML = items.map(x => `<div class="bar"><span title="${esc(label(x))}">${esc(label(x))}</span><i style="width:${(value(x) / max * 100).toFixed(1)}%"></i><em>${fmt(value(x))}</em></div>`).join('');
  }

  function renderSummary() {
    const tok = S.res.reduce((a, d) => a + d.tokens.length, 0);
    const disc = S.pp.discovered().length;
    $('fDocs').textContent = fmt(S.docs.length);
    $('fTok').textContent = fmt(tok);
    $('fVoc').textContent = fmt(S.freq.length);
    $('fNew').textContent = fmt(disc);
    const [a, b, c] = S.freq;
    $('headline').textContent = a
      ? `${fmt(S.docs.length)}편에서 명사 ${fmt(tok)}개를 뽑았습니다. 가장 많이 나온 말은 ‘${a.word}’(${fmt(a.tf)}회)이고, ${b ? `‘${b.word}’` : ''}${c ? `·‘${c.word}’` : ''}${josa((c || b || a).word)} 뒤를 잇습니다.`
      : '추출된 명사가 없습니다. 열 지정과 분석할 텍스트를 확인하세요.';
    const top = S.freq.slice(0, 16), max = Math.max(1, ...top.map(x => x.tf));
    $('topbars').innerHTML = top.map(x => `<div class="tb"><span>${esc(x.word)}</span><i style="width:${(x.tf / max * 100).toFixed(1)}%"></i><em>${fmt(x.tf)}</em></div>`).join('');
  }

  function renderPre() {
    const q = $('preSearch').value.trim();
    const rows = [];
    for (const d of S.docs) {
      const r = S.res[d.no - 1];
      const toks = r.tokens.join(' ');
      if (q && !d.title.includes(q) && !r.tokens.includes(q)) continue;
      rows.push(`<tr><td class="n">${d.no}</td><td class="n">${esc(d.year)}</td><td>${esc(d.title)}${d.absForeign ? ' <span class="muted">(영문 초록 제외)</span>' : ''}</td><td class="tok">${esc(toks)}</td><td class="n">${r.tokens.length}</td></tr>`);
    }
    $('preBody').innerHTML = rows.join('');
    $('preCount').textContent = `${fmt(rows.length)}편 표시`;
    const disc = S.pp.discovered();
    $('discBody').innerHTML = disc.map(x => `<tr><td>${esc(x.word)}</td><td>${esc(x.kind)}</td><td class="n">${fmt(x.n)}</td><td class="n">${+x.pos.toFixed(1)}</td><td class="n">${+x.neg.toFixed(1)}</td><td class="n">${x.coh == null ? '–' : x.coh.toFixed(3)}</td></tr>`).join('')
      || '<tr><td colspan="6" class="muted">없음</td></tr>';
  }

  function renderFreq() {
    const n = +$('freqN').value;
    bars($('freqBars'), S.freq.slice(0, n), x => x.word, x => x.tf);
    const total = S.freq.reduce((a, x) => a + x.tf, 0);
    $('freqBody').innerHTML = S.freq.slice(0, 300).map((x, i) => `<tr><td class="n">${i + 1}</td><td>${esc(x.word)}</td><td class="n">${fmt(x.tf)}</td><td class="n">${fmt(x.df)}</td><td class="n">${pct(x.tf / total, 2)}</td></tr>`).join('');
  }

  function renderNgram() {
    const list = $('ngN').value === '3' ? S.ng3 : S.ng2;
    bars($('ngBars'), list.slice(0, 25), x => x.gram, x => x.tf);
    $('ngBody').innerHTML = list.slice(0, 300).map((x, i) => `<tr><td class="n">${i + 1}</td><td>${esc(x.gram)}</td><td class="n">${fmt(x.tf)}</td><td class="n">${fmt(x.df)}</td></tr>`).join('');
  }

  function renderTfidf() {
    $('tfBody').innerHTML = S.tf.terms.slice(0, 300).map((x, i) => `<tr><td class="n">${i + 1}</td><td>${esc(x.word)}</td><td class="n">${fmt(x.tf)}</td><td class="n">${fmt(x.df)}</td><td class="n">${x.idf.toFixed(3)}</td><td class="n">${x.sum.toFixed(3)}</td></tr>`).join('');
    $('tdBody').innerHTML = S.docs.map(d => `<tr><td class="n">${d.no}</td><td>${esc(d.title)}</td><td class="tok">${esc(S.tf.perDoc[d.no - 1].map(([w, s]) => `${w}(${s.toFixed(2)})`).join(', '))}</td></tr>`).join('');
  }

  /* ── 워드클라우드 ─────────────────────────────────────────── */
  function setCloudDefaults() {
    const N = S.docs.length;
    const ex = S.freq.filter(x => x.df / N >= 0.8).map(x => x.word);
    $('cloudEx').value = ex.join(', ');
  }
  function cloudList(n, exclude) {
    const ex = new Set(exclude);
    const items = S.freq.filter(x => !ex.has(x.word)).slice(0, n);
    const max = Math.max(1, ...items.map(x => x.tf));
    return items.map(x => [x.word, Math.round(15 + 85 * Math.pow(x.tf / max, 0.7))]);
  }
  const darkMode = () => {
    const t = document.documentElement.dataset.theme;
    return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  };
  function paintCloud(canvas, list, dark) {
    return new Promise(resolve => {
      if (!window.WordCloud || !WordCloud.isSupported) { resolve(false); return; }
      const cols = dark ? ['#38d68f', '#e9f5ee', '#8fe3b8', '#f5a25d', '#7fb8ff'] : ['#00a862', '#0b0b10', '#b54708', '#2563eb', '#007a47'];
      // 이웃한 단어가 한 덩어리로 읽히지 않도록 단어마다 색을 돌려 씀
      const hue = w => { let h = 0; for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return cols[h % cols.length]; };
      const done = () => { canvas.removeEventListener('wordcloudstop', done); resolve(true); };
      canvas.addEventListener('wordcloudstop', done);
      WordCloud(canvas, { list, gridSize: Math.round(canvas.width / 70), weightFactor: 1, fontFamily: '"Noto Sans KR", sans-serif', fontWeight: 700,
        color: w => hue(w), rotateRatio: 0,
        backgroundColor: dark ? '#0b1d13' : '#ffffff', shrinkToFit: true, drawOutOfBound: false });
    });
  }
  async function drawCloud() {
    if (!S.freq.length) return;
    try { await document.fonts.load('700 40px "Noto Sans KR"'); } catch (e) { /* 기본 글꼴 */ }
    const ex = $('cloudEx').value.split(',').map(s => s.trim()).filter(Boolean);
    const ok = await paintCloud($('cloud'), cloudList(+$('cloudN').value, ex), darkMode());
    $('cloudNote').textContent = ok ? (ex.length ? `뺀 단어: ${ex.join(', ')}` : '') : '이 브라우저에서는 워드클라우드를 그릴 수 없습니다.';
  }

  /* ── 토픽모델링 ───────────────────────────────────────────── */
  function topicParams() {
    return { K: Math.min(15, Math.max(2, +$('tK').value || 5)), iters: Math.min(3000, Math.max(100, +$('tIt').value || 1000)),
      minDf: Math.max(1, +$('tMin').value || 3), maxDf: Math.min(100, Math.max(10, +$('tMax').value || 50)) / 100 };
  }
  async function runTopic(token) {
    if (!S.res) return;
    const my = typeof token === 'number' ? token : (S.seq || 0);
    const p = topicParams();
    const corpus = NLP.ldaCorpus(S.res, p.minDf, p.maxDf);
    S.corpus = corpus;
    if (corpus.vocab.length < p.K * 3) { $('topicNote').textContent = '어휘가 너무 적어 토픽을 추정할 수 없습니다. 최소 문서빈도를 낮추거나 최대 문서비율을 올려 보세요.'; $('topics').innerHTML = ''; S.model = null; return; }
    $('topicBtn').disabled = $('kBtn').disabled = true;
    let model;
    try {
      model = await NLP.lda(corpus, p.K, { iters: p.iters, onProgress: async f => {
        if (my !== S.seq) throw new Error('superseded');
        status(`토픽 추정 중… ${Math.round(f * 100)}%`); await tick();
      } });
    } catch (e) { if (my !== S.seq) return; throw e; }
    if (my !== S.seq) return;   // 그 사이 다른 파일로 분석이 새로 시작됨
    S.model = model;
    S.umass = NLP.umass(model, corpus, 10);
    $('topicBtn').disabled = $('kBtn').disabled = false;
    status('');
    renderTopics();
  }
  function topicSummary() {
    const m = S.model, K = m.K, totalTok = m.tokensPerTopic.reduce((a, b) => a + b, 0);
    const dom = S.docs.map((d, i) => { const th = m.theta[i]; let b = 0; for (let k = 1; k < K; k++) if (th[k] > th[b]) b = k; return b; });
    return Array.from({ length: K }, (_, k) => {
      const docs = S.docs.map((d, i) => [d, m.theta[i][k]]).sort((a, b) => b[1] - a[1]);
      return { k, share: m.tokensPerTopic[k] / totalTok, words: NLP.topWords(m, k, 10), ndocs: dom.filter(x => x === k).length, rep: docs.slice(0, 3), umass: S.umass.per[k] };
    });
  }
  function renderTopics() {
    const m = S.model, c = S.corpus, P = m.params;
    $('topicNote').textContent = `어휘 ${fmt(c.vocab.length)}개로 추정했습니다(최소 문서빈도 ${topicParams().minDf}, 최대 문서비율 ${pct(topicParams().maxDf, 0)}). `
      + (c.removedHigh.length ? `너무 많은 논문에 나와 토픽 구분을 흐리는 ${c.removedHigh.slice(0, 8).map(x => `‘${x.word}’`).join(', ')}${c.removedHigh.length > 8 ? ' 등' : ''}은 뺐습니다. ` : '')
      + `α=${P.alpha.toFixed(2)}(50/K), β=${P.beta}, 반복 ${fmt(P.iters)}회, 난수 시드 ${P.seed}. 평균 UMass 일관성 ${S.umass.mean.toFixed(3)}.`;
    $('topics').innerHTML = topicSummary().map(t => {
      const max = t.words[0].p;
      return `<div class="topic"><h4>토픽 ${t.k + 1}</h4><div class="muted">토큰 비중 ${pct(t.share)} · 주 토픽 논문 ${t.ndocs}편 · UMass ${t.umass.toFixed(2)}</div>
        <div class="bars" style="margin-top:10px">${t.words.map(w => `<div class="bar"><span>${esc(w.word)}</span><i style="width:${(w.p / max * 100).toFixed(1)}%"></i><em>${w.p.toFixed(3)}</em></div>`).join('')}</div>
        <ol>${t.rep.map(([d, th]) => `<li>${esc(d.title)} (${pct(th, 0)})</li>`).join('')}</ol></div>`;
    }).join('');
  }
  async function compareK() {
    if (!S.res) return;
    const p = topicParams();
    const corpus = NLP.ldaCorpus(S.res, p.minDf, p.maxDf);
    $('kBtn').disabled = $('topicBtn').disabled = true;
    const out = [], my = S.seq;
    for (let K = 2; K <= 10; K++) {
      status(`토픽 수 비교 중… K=${K}`);
      await tick();
      if (my !== S.seq) return;
      const m = await NLP.lda(corpus, K, { iters: 300 });
      out.push({ K, umass: NLP.umass(m, corpus, 10).mean });
    }
    S.kcomp = out;
    $('kBtn').disabled = $('topicBtn').disabled = false;
    status('');
    const lo = Math.min(...out.map(x => x.umass)), hi = Math.max(...out.map(x => x.umass));
    const best = out.reduce((a, b) => (b.umass > a.umass ? b : a));
    $('kChart').innerHTML = out.map(x => `<div class="${x === best ? 'best' : ''}"><span>${x.umass.toFixed(2)}</span><i style="height:${(20 + 80 * (x.umass - lo) / ((hi - lo) || 1)).toFixed(0)}%"></i><b>K=${x.K}</b></div>`).join('');
    $('kNote').textContent = `가장 높은 값은 K=${best.K}(${best.umass.toFixed(3)})입니다. UMass는 토픽 수가 적을수록 높게 나오는 경향이 있으므로 토픽 상위 단어가 해석되는지와 함께 정하세요. (비교는 반복 300회로 빠르게 계산)`;
    $('kBox').hidden = false;
  }

  /* ── 분석 방법 ────────────────────────────────────────────── */
  function methodRows() {
    const o = S.opts, f = o.fields, disc = S.pp.discovered();
    const fieldNames = [f.title && '제목', f.keywords && '키워드', f.abstract && '초록·본문'].filter(Boolean).join(', ');
    const foreign = S.docs.filter(d => d.absForeign).length;
    return [
      ['데이터', `${S.fileName}, 분석 논문 ${fmt(S.docs.length)}편. 분석 텍스트: ${fieldNames}.${foreign ? ` 한글이 없는 영문 초록 ${foreign}편은 초록을 빼고 나머지 텍스트만 분석.` : ''}`],
      ['정제', '보이지 않는 문자 제거, 연속 공백을 한 칸으로. 초록은 문장 단위(. ? ! 뒤)로, 키워드는 쉼표·세미콜론 단위로 나눔. 한글이 아닌 문자는 어절 경계로 처리.'],
      ['정규화', `같은 개념의 띄어쓰기 변이를 정규식 ${fmt(o.normalize.length)}개 규칙으로 통일(예: '고교 학점제' → '고교학점제').`],
      ['사용자 사전', `${fmt(o.userDict.length)}개 단어는 쪼개지 않고 한 명사로 처리. 어절 안에서 가장 긴 사전 단어부터 먼저 찾음.`],
      ['형태소 분석', 'open-korean-text(Okt) 명사 사전 26,498개와 조사·어미 사전을 써서 어절마다 [명사열 + 조사·어미 꼬리]로 나눔. 명사 수가 가장 적은(긴 명사 우선) 분석을 고르고, 같으면 명사가 덮는 글자 수가 많은 쪽, 다음으로 앞 명사가 긴 쪽을 고름.'],
      ['미등록어 인정', `사전에 없는 말은 이 데이터에서 조사·하다·적이 붙은 근거가 ${o.minEvidence}회 이상이고 그 비율이 60% 이상일 때 명사로 인정(soynlp의 L-R 분해 아이디어). 사전 명사 둘 이상이 붙은 복합명사는 응집확률 ${o.cohesion} 이상일 때만 한 단어로 묶음. 이번 분석에서 ${fmt(disc.length)}개 인정.`],
      ['중의어 처리', "사전에 명사로 올라 있지만 동사·형용사 어간이나 부사로도 쓰이는 말(통해, 대한, 보이, 이루 등)은 조사가 실제로 붙은 근거가 있을 때만 명사로 봄."],
      ['품사 선택', `명사만 사용. 1음절 명사는 빼되 ${o.keepOne.join(', ') || '없음'}은 남김. 조사·어미와 꼴이 같은 말(부터, 도록 등)도 뺌.${o.includeLatin ? ' 영문 대문자 약어는 포함.' : ''}`],
      ['불용어', `연구 절차 상투어(연구, 분석, 결과 등)와 형식명사·기능어 ${fmt(o.stopwords.length)}개를 뺌.`],
      ['키워드 빈도', '빈도(전체 출현 수)와 문서빈도(나온 논문 수)를 함께 셈.'],
      ['워드클라우드', '빈도 상위 단어를 빈도^0.7에 비례한 크기로 배치. 문서빈도 80% 이상인 검색어는 기본으로 제외.'],
      ['n-gram', '한 문장(키워드는 키워드 하나) 안에서 이어 나온 명사 2개·3개 묶음을 셈. 같은 단어 반복 묶음은 제외.'],
      ['TF-IDF', 'scikit-learn TfidfVectorizer 기본값과 같은 계산: tf × (ln((1+N)/(1+df)) + 1), 논문별 L2 정규화. 단어별 합계와 논문별 상위 5개 특징어를 냄.'],
      ['토픽모델링', 'LDA를 collapsed Gibbs sampling(Griffiths & Steyvers, 2004)으로 추정. α=50/K, β=0.01, 시드 고정으로 같은 설정이면 같은 결과. 최소 문서빈도 미만·최대 문서비율 초과 단어는 제외. 토픽 품질은 UMass 일관성으로 비교.'],
    ];
  }
  function renderMethod() {
    $('methodBox').innerHTML = '<div class="scroll"><table><tbody>' + methodRows().map(([a, b]) => `<tr><th style="width:9em">${esc(a)}</th><td>${esc(b)}</td></tr>`).join('') + '</tbody></table></div>'
      + '<p class="muted" style="margin-top:14px">참고: 위키독스 「딥 러닝을 이용한 자연어 처리 입문」 02장 텍스트 전처리(토큰화·정제·정규화·불용어), 02-10 한국어 전처리 패키지(soynlp 응집확률, 사용자 사전), 03-03 N-gram, 04-04 TF-IDF, 26-02 LDA.</p>';
  }

  /* ── 표 복사 ──────────────────────────────────────────────── */
  const tsv = rows => rows.map(r => r.map(c => String(c == null ? '' : c).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
  const COPY = {
    pre: () => tsv([['번호', '연도', '논문명', '제목_명사', '키워드_명사', '초록_명사', '통합_명사', '토큰수']].concat(S.docs.map(d => { const r = S.res[d.no - 1]; return [d.no, d.year, d.title, (r.fields.title || []).join(' '), (r.fields.keywords || []).join(' '), (r.fields.abstract || []).join(' '), r.tokens.join(' '), r.tokens.length]; }))),
    disc: () => tsv([['단어', '인정 근거', '출현', '조사·하다 결합', '어미 결합', '응집확률']].concat(S.pp.discovered().map(x => [x.word, x.kind, x.n, +x.pos.toFixed(1), +x.neg.toFixed(1), x.coh == null ? '' : x.coh.toFixed(3)]))),
    freq: () => tsv([['순위', '단어', '빈도', '문서빈도']].concat(S.freq.map((x, i) => [i + 1, x.word, x.tf, x.df]))),
    ngram: () => { const l = $('ngN').value === '3' ? S.ng3 : S.ng2; return tsv([['순위', 'n-gram', '빈도', '문서빈도']].concat(l.map((x, i) => [i + 1, x.gram, x.tf, x.df]))); },
    tfidf: () => tsv([['순위', '단어', 'TF', 'DF', 'IDF', 'TF-IDF 합', 'TF-IDF 평균']].concat(S.tf.terms.map((x, i) => [i + 1, x.word, x.tf, x.df, x.idf.toFixed(4), x.sum.toFixed(4), x.mean.toFixed(4)]))),
    tfdoc: () => tsv([['번호', '논문명', '특징어']].concat(S.docs.map(d => [d.no, d.title, S.tf.perDoc[d.no - 1].map(([w, s]) => `${w}(${s.toFixed(3)})`).join(', ')]))),
    topic: () => S.model ? tsv([['토픽', '순위', '단어', '확률']].concat(topicSummary().flatMap(t => t.words.map((w, i) => [t.k + 1, i + 1, w.word, w.p.toFixed(4)])))) : '',
  };
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-copy]');
    if (!b || !S.res) return;
    const old = b.textContent;
    try { await navigator.clipboard.writeText(COPY[b.dataset.copy]()); b.textContent = '복사했습니다'; }
    catch (err) { b.textContent = '복사가 막혀 있습니다'; }
    setTimeout(() => { b.textContent = old; }, 1600);
  });

  /* ── 엑셀 내보내기 ────────────────────────────────────────── */
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  function barsPng(items, title) {
    const c = document.createElement('canvas'), W = 1100, rowH = 28, H = 70 + items.length * rowH;
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#0b0b10'; g.font = '700 24px "Noto Sans KR", sans-serif'; g.fillText(title, 24, 40);
    const max = Math.max(1, ...items.map(x => x[1]));
    g.font = '16px "Noto Sans KR", sans-serif';
    items.forEach(([w, v], i) => {
      const y = 62 + i * rowH;
      g.fillStyle = '#0b0b10'; g.textAlign = 'right'; g.fillText(w, 250, y + 17);
      g.fillStyle = '#00a862'; g.fillRect(262, y + 4, (W - 380) * v / max, 18);
      g.fillStyle = '#4b5563'; g.textAlign = 'left'; g.fillText(fmt(v), 270 + (W - 380) * v / max, y + 18);
    });
    return c.toDataURL('image/png');
  }
  async function buildWorkbook() {
    if (!window.ExcelJS) await loadScript('https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js');
    const wb = new ExcelJS.Workbook();
    wb.creator = '논문 전처리·분석기';
    wb.created = S.ran;
    const FONT = 'Malgun Gothic', GREEN = 'FF00A862', MIST = 'FFEAFAF2';
    const head = (ws, n) => {
      const r = ws.getRow(1);
      for (let c = 1; c <= n; c++) {
        const cell = r.getCell(c);
        cell.font = { name: FONT, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      }
      r.height = 24;
    };
    const table = (name, headers, rows, widths, opt) => {
      const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = widths.map(w => ({ width: w }));
      ws.addRow(headers);
      for (const r of rows) ws.addRow(r);
      ws.eachRow((row, i) => row.eachCell(c => { if (i > 1) c.font = { name: FONT, size: 10 }; c.alignment = Object.assign({ vertical: 'top' }, c.alignment || {}, (opt && opt.wrap || []).includes(c.col) ? { wrapText: true } : {}); }));
      head(ws, headers.length);
      if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
      return ws;
    };
    // 요약
    const sum = wb.addWorksheet('요약', { views: [{ showGridLines: false }] });
    sum.columns = [{ width: 24 }, { width: 100 }];
    const tok = S.res.reduce((a, d) => a + d.tokens.length, 0);
    sum.addRow(['논문 전처리·분석 결과']);
    sum.mergeCells('A1:B1');
    sum.getCell('A1').font = { name: FONT, size: 16, bold: true, color: { argb: GREEN } };
    sum.addRow([`${fmt(S.docs.length)}편에서 명사 ${fmt(tok)}개(서로 다른 명사 ${fmt(S.freq.length)}개)를 추출. 최다 키워드: ${S.freq.slice(0, 5).map(x => `${x.word}(${x.tf})`).join(', ')}`]);
    sum.mergeCells('A2:B2');
    sum.getRow(2).height = 34;
    sum.addRow([]);
    const info = [['파일', S.fileName], ['분석 일시', S.ran.toLocaleString('ko-KR')], ['분석 논문 수', S.docs.length], ['추출 명사(토큰)', tok], ['서로 다른 명사', S.freq.length],
      ['새로 인정한 단어', S.pp.discovered().length], ['토픽 수', S.model ? S.model.K : '-'], ['평균 UMass 일관성', S.model ? +S.umass.mean.toFixed(4) : '-']];
    const r0 = sum.rowCount + 1;
    sum.addRow(['항목', '값']);
    info.forEach(x => sum.addRow(x));
    head({ getRow: () => sum.getRow(r0) }, 2);
    sum.addRow([]);
    const r1 = sum.rowCount + 1;
    sum.addRow(['단계', '방법과 기준']);
    methodRows().forEach(x => sum.addRow(x));
    head({ getRow: () => sum.getRow(r1) }, 2);
    sum.getCell('A2').font = { name: FONT, size: 11 };
    sum.getCell('A2').alignment = { vertical: 'top', wrapText: true };
    sum.eachRow((row, i) => { if (i > 2) row.eachCell(c => { if (i !== r0 && i !== r1) c.font = { name: FONT, size: 10, bold: c.col === 1 }; c.alignment = { vertical: 'top', wrapText: true }; }); });
    // 전처리 결과
    table('전처리 결과', ['번호', '연도', '학술지', '논문명', '제목_명사', '키워드_명사', '초록_명사', '통합_명사', '토큰수'],
      S.docs.map(d => { const r = S.res[d.no - 1]; return [d.no, d.year, d.journal, d.title, (r.fields.title || []).join(' '), (r.fields.keywords || []).join(' '), (r.fields.abstract || []).join(' '), r.tokens.join(' '), r.tokens.length]; }),
      [6, 7, 18, 46, 30, 30, 60, 60, 8], { wrap: [4, 5, 6, 7, 8] });
    // 키워드 빈도 (비율은 수식)
    const fq = table('키워드 빈도', ['순위', '단어', '빈도', '문서빈도', '비율'], [], [7, 18, 10, 10, 10]);
    const total = S.freq.reduce((a, x) => a + x.tf, 0), last = S.freq.length + 1;
    S.freq.forEach((x, i) => {
      const row = fq.addRow([i + 1, x.word, x.tf, x.df, { formula: `C${i + 2}/SUM(C$2:C$${last})`, result: x.tf / total }]);
      row.eachCell(c => { c.font = { name: FONT, size: 10 }; });
      row.getCell(5).numFmt = '0.00%';
    });
    if (S.freq.length) fq.autoFilter = 'A1:E1';
    const ngRows = l => l.filter(x => x.tf >= 2).slice(0, 3000).map((x, i) => [i + 1, x.gram, x.tf, x.df]);
    table('2-gram', ['순위', '2-gram', '빈도', '문서빈도'], ngRows(S.ng2), [7, 30, 10, 10]);
    table('3-gram', ['순위', '3-gram', '빈도', '문서빈도'], ngRows(S.ng3), [7, 40, 10, 10]);
    const tfw = table('TF-IDF 단어', ['순위', '단어', 'TF', 'DF', 'IDF', 'TF-IDF 합', 'TF-IDF 평균'], S.tf.terms.map((x, i) => [i + 1, x.word, x.tf, x.df, x.idf, x.sum, x.mean]), [7, 18, 9, 9, 10, 12, 12]);
    tfw.getColumn(5).numFmt = '0.0000'; tfw.getColumn(6).numFmt = '0.0000'; tfw.getColumn(7).numFmt = '0.0000';
    const tdh = ['번호', '논문명'];
    for (let i = 1; i <= 5; i++) tdh.push(`특징어${i}`, `점수${i}`);
    const tdw = table('TF-IDF 논문별', tdh, S.docs.map(d => [d.no, d.title].concat(...S.tf.perDoc[d.no - 1].map(([w, s]) => [w, s]))), [6, 46, 12, 8, 12, 8, 12, 8, 12, 8, 12, 8], { wrap: [2] });
    for (let i = 4; i <= 12; i += 2) tdw.getColumn(i).numFmt = '0.000';
    if (S.model) {
      const ts = topicSummary();
      const tw = table('토픽-단어', ['토픽', '토큰 비중', '주 토픽 논문 수', 'UMass', '순위', '단어', '확률'],
        ts.flatMap(t => t.words.map((w, i) => [t.k + 1, i ? '' : t.share, i ? '' : t.ndocs, i ? '' : t.umass, i + 1, w.word, w.p])), [7, 11, 14, 10, 7, 18, 10]);
      tw.getColumn(2).numFmt = '0.0%'; tw.getColumn(4).numFmt = '0.000'; tw.getColumn(7).numFmt = '0.0000';
      tw.eachRow((row, i) => { if (i > 1 && row.getCell(5).value === 1) row.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: MIST } }; }); });
      const K = S.model.K, dh = ['번호', '논문명', '주 토픽'];
      for (let k = 1; k <= K; k++) dh.push(`토픽${k}`);
      const dt = table('논문-토픽', dh, S.docs.map((d, i) => { const th = Array.from(S.model.theta[i]); let b = 0; th.forEach((v, k) => { if (v > th[b]) b = k; }); return [d.no, d.title, b + 1].concat(th); }), [6, 46, 8].concat(Array(K).fill(9)), { wrap: [2] });
      for (let k = 4; k <= 3 + K; k++) dt.getColumn(k).numFmt = '0.000';
      const rep = table('토픽 대표 논문', ['토픽', '순위', '논문명', '토픽 비중'], ts.flatMap(t => t.rep.map(([d, th], i) => [t.k + 1, i + 1, d.title, th])), [7, 7, 70, 10], { wrap: [3] });
      rep.getColumn(4).numFmt = '0.0%';
    }
    if (S.kcomp) table('토픽 수 비교', ['토픽 수(K)', '평균 UMass(반복 300회)'], S.kcomp.map(x => [x.K, x.umass]), [12, 22]).getColumn(2).numFmt = '0.000';
    // 사전·불용어
    const o = S.opts, disc = S.pp.discovered();
    const dw = table('사전·불용어', ['새로 인정한 단어', '인정 근거', '출현', '조사·하다 결합', '어미 결합', '응집확률', '', '사용자 사전', '불용어', '정규화 규칙(정규식)', '통일 표기'],
      Array.from({ length: Math.max(disc.length, o.userDict.length, o.stopwords.length, o.normalize.length) }, (_, i) => {
        const x = disc[i];
        return [x ? x.word : '', x ? x.kind : '', x ? x.n : '', x ? +x.pos.toFixed(1) : '', x ? +x.neg.toFixed(1) : '', x && x.coh != null ? +x.coh.toFixed(3) : '', '',
          o.userDict[i] || '', o.stopwords[i] || '', o.normalize[i] ? o.normalize[i][0] : '', o.normalize[i] ? o.normalize[i][1] : ''];
      }), [16, 22, 8, 13, 10, 10, 3, 18, 12, 34, 18]);
    dw.getRow(1).getCell(7).fill = { type: 'pattern', pattern: 'none' };
    // 시각화
    const vis = wb.addWorksheet('시각화', { views: [{ showGridLines: false }] });
    vis.getCell('A1').value = '워드클라우드와 키워드 빈도';
    vis.getCell('A1').font = { name: FONT, size: 14, bold: true, color: { argb: GREEN } };
    const off = document.createElement('canvas');
    off.width = 1280; off.height = 800;
    const ex = $('cloudEx').value.split(',').map(s => s.trim()).filter(Boolean);
    if (await paintCloud(off, cloudList(+$('cloudN').value, ex), false)) {
      vis.addImage(wb.addImage({ base64: off.toDataURL('image/png'), extension: 'png' }), { tl: { col: 0, row: 2 }, ext: { width: 960, height: 600 } });
      vis.getCell('A34').value = ex.length ? `워드클라우드에서 뺀 단어: ${ex.join(', ')}` : '';
    }
    vis.addImage(wb.addImage({ base64: barsPng(S.freq.slice(0, 20).map(x => [x.word, x.tf]), '키워드 빈도 상위 20'), extension: 'png' }), { tl: { col: 0, row: 36 }, ext: { width: 880, height: (70 + 20 * 28) * 0.8 } });
    vis.addImage(wb.addImage({ base64: barsPng(S.ng2.slice(0, 15).map(x => [x.gram, x.tf]), '2-gram 상위 15'), extension: 'png' }), { tl: { col: 0, row: 66 }, ext: { width: 880, height: (70 + 15 * 28) * 0.8 } });
    return wb.xlsx.writeBuffer();
  }
  const outName = () => `분석결과_${S.fileName.replace(/\.[^.]+$/, '').replace(/^예시: /, '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}.xlsx`;
  window.__buildXlsx = async () => {   // 개발 확인용: 만든 엑셀을 base64로 돌려줌
    const buf = new Uint8Array(await buildWorkbook());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  };
  $('xlsxBtn').addEventListener('click', async () => {
    if (!downloads) return;
    const b = $('xlsxBtn'), old = b.textContent;
    b.disabled = true; b.textContent = '엑셀 만드는 중…';
    try {
      const buf = await buildWorkbook();
      await downloads.save({ filename: outName(), data: new Blob([buf]) });
      status('엑셀을 저장했습니다.');
    } catch (e) {
      status(e && e.code === 'declined' ? '저장을 취소했습니다.' : '엑셀을 저장하지 못했습니다: ' + ((e && (e.message || e.code)) || e));
    }
    b.disabled = false; b.textContent = old;
  });
  $('cloudSave').addEventListener('click', async () => {
    if (!downloads) return;
    $('cloud').toBlob(async blob => {
      try { await downloads.save({ filename: 'wordcloud.png', data: blob }); } catch (e) { status('그림을 저장하지 못했습니다.'); }
    }, 'image/png');
  });

  /* ── 이벤트 ───────────────────────────────────────────────── */
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('[data-tab]').forEach(x => x.setAttribute('aria-selected', String(x === b)));
    document.querySelectorAll('.panel').forEach(p => { p.hidden = p.id !== 'p-' + b.dataset.tab; });
    if (b.dataset.tab === 'cloud') drawCloud();
  }));
  $('file').addEventListener('change', e => { const f = e.target.files[0]; if (f) readFile(f); e.target.value = ''; });
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) readFile(f); });
  $('sampleBtn').addEventListener('click', loadSample);
  $('runBtn').addEventListener('click', runAll);
  $('resetBtn').addEventListener('click', () => { fillDefaults(); for (const id of ['useTitle', 'useKw', 'useAbs']) $(id).checked = true; $('useLatin').checked = false; });
  $('preSearch').addEventListener('input', () => S.res && renderPre());
  $('freqN').addEventListener('change', () => S.res && renderFreq());
  $('ngN').addEventListener('change', () => S.res && renderNgram());
  $('cloudBtn').addEventListener('click', drawCloud);
  $('cloudN').addEventListener('change', drawCloud);
  $('topicBtn').addEventListener('click', runTopic);
  $('kBtn').addEventListener('click', compareK);
  for (const id of ['mTitle', 'mKw', 'mAbs', 'mYear', 'mJour']) $(id).addEventListener('change', () => { $('runBtn').disabled = false; });

  /* ── 시작: 예시 데이터로 바로 분석 ─────────────────────────── */
  fillDefaults();
  $('xlsxBtn').hidden = true;
  (async () => {
    try {
      S.dictReady = fetch('dict.json').then(r => r.json());
      S.dict = await S.dictReady;
    } catch (e) {
      $('headline').textContent = '사전 파일을 불러오지 못했습니다. 새로고침해 주세요.';
      status(String(e && e.message || e));
      return;
    }
    try { await loadSample(); }
    catch (e) { if (!S.rows || !S.rows.length) status('예시 데이터를 불러오지 못했습니다. 엑셀 파일을 올려 주세요.'); }
  })();
  if (window.claude && window.claude.use) {
    window.claude.use('downloads').then(d => {
      downloads = d;
      $('xlsxBtn').hidden = !d;
      $('cloudSave').hidden = !d;
    }).catch(() => {});
  } else {
    // Claude 밖(GitHub Pages 등)에서는 브라우저 기본 다운로드 사용
    downloads = {
      save: async ({ filename, data }) => {
        const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }
    };
    $('xlsxBtn').hidden = false;
    $('cloudSave').hidden = false;
  }
}
