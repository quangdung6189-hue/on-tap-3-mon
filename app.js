(function () {
  'use strict';

  const DATA = window.QUIZ_DATA;
  if (!DATA || !Array.isArray(DATA.subjects)) {
    document.getElementById('appMain').innerHTML =
      '<div class="card">Không tải được dữ liệu câu hỏi (<code>data/questions.js</code>).</div>';
    return;
  }

  const STORAGE_KEY = 'ontap3mon_state_v1';
  const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          theme: parsed.theme || 'light',
          mastered: parsed.mastered || {},
          wrong: parsed.wrong || {},
          history: parsed.history || { tthcm: [], lsd: [], cnxh: [] },
        };
      }
    } catch (_) {}
    return {
      theme: 'light',
      mastered: {},
      wrong: {},
      history: { tthcm: [], lsd: [], cnxh: [] },
    };
  }

  const store = loadStore();

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (_) {}
  }

  // App state
  const state = {
    view: 'home', // 'home' | 'subject'
    subjectId: null,
    mode: 'practice', // 'practice' | 'exam' | 'flashcard' | 'bank'
    // Practice session
    practice: {
      week: 'all', // 'all' | 'wrong' | 'unseen' | number
      shuffleQ: false,
      shuffleOpt: false,
      instant: true,
      lsdFormat: 'mcq', // 'mcq' | 'type'
      list: [],
      index: 0,
      responses: {}, // qId -> { selectedIdx, text, isCorrect, revealed, optionOrder }
    },
    // Flashcard session
    flash: {
      week: 'all',
      shuffle: false,
      list: [],
      index: 0,
      flipped: false,
    },
    // Bank browser
    bank: {
      week: 'all',
      query: '',
      showAnswers: true,
    },
    // Exam session (strictly 1 subject)
    exam: {
      stage: 'config', // 'config' | 'running' | 'result'
      selectedWeeks: [], // empty = all
      count: 30,
      minutes: 30, // 0 = unlimited
      shuffleOpt: true,
      questions: [],
      optionOrders: {}, // qId -> array of original indices
      answers: {}, // qId -> { selectedIdx, text }
      flagged: {}, // qId -> true
      index: 0,
      startedAt: 0,
      endsAt: 0,
      timerId: null,
      result: null,
      reviewFilter: 'all', // 'all' | 'wrong' | 'correct'
    },
  };

  // Helpers
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normText(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9\s/]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function checkShortAnswer(userText, q) {
    const u = normText(userText);
    if (!u) return false;
    if (q.blanks && q.blanks.length > 0) {
      // Match all blanks (user can separate with comma, slash, semicolon, or space)
      const joined = normText(q.blanks.join(' '));
      if (u === joined) return true;
      return q.blanks.every((b) => u.includes(normText(b)));
    }
    const target = normText(q.answerText || '');
    if (!target) return false;
    return u === target || (u.length >= 4 && target.includes(u) && u.length >= target.length * 0.75);
  }

  function shuffleArr(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function getSubject(id) {
    return DATA.subjects.find((s) => s.id === id);
  }

  function subjectStats(subj) {
    let mastered = 0;
    let wrong = 0;
    for (const q of subj.questions) {
      if (store.mastered[q.id]) mastered++;
      if (store.wrong[q.id]) wrong++;
    }
    return { total: subj.count, mastered, wrong };
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function confirmModal(title, message, okLabel = 'Xác nhận', danger = false) {
    return new Promise((resolve) => {
      const dlg = document.getElementById('confirmDialog');
      document.getElementById('confirmTitle').textContent = title;
      document.getElementById('confirmMessage').textContent = message;
      const okBtn = document.getElementById('confirmOkBtn');
      okBtn.textContent = okLabel;
      okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
      const onClose = () => {
        dlg.removeEventListener('close', onClose);
        resolve(dlg.returnValue === 'confirm');
      };
      dlg.addEventListener('close', onClose);
      dlg.showModal();
    });
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', store.theme);
    const btn = document.getElementById('btnTheme');
    btn.textContent = store.theme === 'dark' ? '☀️ Giao diện sáng' : '🌙 Giao diện tối';
  }

  function stopExamTimer() {
    if (state.exam.timerId) {
      clearInterval(state.exam.timerId);
      state.exam.timerId = null;
    }
  }

  // Navigation
  function openHome() {
    if (state.exam.stage === 'running') {
      confirmModal('Rời bài kiểm tra?', 'Bài kiểm tra đang chạy sẽ không được lưu nếu bạn rời đi.', 'Rời đi', true).then((ok) => {
        if (!ok) return;
        stopExamTimer();
        state.exam.stage = 'config';
        state.view = 'home';
        state.subjectId = null;
        renderAll();
      });
      return;
    }
    state.view = 'home';
    state.subjectId = null;
    renderAll();
  }

  function openSubject(subjectId, mode = 'practice', week = 'all') {
    if (state.exam.stage === 'running' && (subjectId !== state.subjectId || mode !== 'exam')) {
      confirmModal('Rời bài kiểm tra?', 'Bài kiểm tra đang chạy sẽ bị hủy nếu bạn chuyển môn hoặc chế độ.', 'Chuyển ngay', true).then((ok) => {
        if (!ok) return;
        stopExamTimer();
        state.exam.stage = 'config';
        enterSubject(subjectId, mode, week);
      });
      return;
    }
    enterSubject(subjectId, mode, week);
  }

  function enterSubject(subjectId, mode, week) {
    const subj = getSubject(subjectId);
    if (!subj) return;
    state.view = 'subject';
    state.subjectId = subjectId;
    state.mode = mode;
    document.documentElement.style.setProperty('--accent', subj.accent);

    if (mode === 'practice') {
      state.practice.week = week;
      rebuildPracticeList();
    } else if (mode === 'flashcard') {
      state.flash.week = week === 'wrong' || week === 'unseen' ? 'all' : week;
      rebuildFlashList();
    } else if (mode === 'bank') {
      state.bank.week = typeof week === 'number' ? week : 'all';
      state.bank.query = '';
    } else if (mode === 'exam') {
      if (state.exam.stage !== 'running') {
        state.exam.stage = 'config';
        state.exam.selectedWeeks = [];
        state.exam.count = Math.min(30, subj.count);
        state.exam.minutes = 30;
      }
    }
    renderAll();
  }

  function rebuildPracticeList() {
    const subj = getSubject(state.subjectId);
    if (!subj) return;
    let items = subj.questions.slice();
    const w = state.practice.week;
    if (w === 'wrong') {
      items = items.filter((q) => store.wrong[q.id]);
    } else if (w === 'unseen') {
      items = items.filter((q) => !store.mastered[q.id]);
    } else if (w !== 'all') {
      items = items.filter((q) => q.week === Number(w));
    }
    if (state.practice.shuffleQ) {
      items = shuffleArr(items);
    }
    state.practice.list = items;
    state.practice.index = 0;
    state.practice.responses = {};
  }

  function rebuildFlashList() {
    const subj = getSubject(state.subjectId);
    if (!subj) return;
    let items = subj.questions.slice();
    if (state.flash.week === 'wrong') {
      items = items.filter((q) => store.wrong[q.id]);
    } else if (state.flash.week !== 'all') {
      items = items.filter((q) => q.week === Number(state.flash.week));
    }
    if (state.flash.shuffle) items = shuffleArr(items);
    state.flash.list = items;
    state.flash.index = 0;
    state.flash.flipped = false;
  }

  function getOptionOrder(q, shouldShuffle, mapObj) {
    if (!q.options) return [];
    if (mapObj[q.id]) return mapObj[q.id];
    const base = q.options.map((_, i) => i);
    const order = shouldShuffle ? shuffleArr(base) : base;
    mapObj[q.id] = order;
    return order;
  }

  // Render Top Subject Tabs
  function renderSubjectTabs() {
    const el = document.getElementById('subjectTabs');
    let html = `<button class="subject-tab ${state.view === 'home' ? 'active' : ''}" data-nav="home" style="--tab-accent:#334155">
      🏠 Tổng quan <span class="pill-count">${DATA.totalQuestions}</span>
    </button>`;
    for (const s of DATA.subjects) {
      const active = state.view === 'subject' && state.subjectId === s.id;
      html += `<button class="subject-tab ${active ? 'active' : ''}" data-nav="subject" data-id="${s.id}" style="--tab-accent:${s.accent}">
        ${esc(s.name)} <span class="pill-count">${s.count} câu</span>
      </button>`;
    }
    el.innerHTML = html;
  }

  // Render Home Dashboard
  function renderHome() {
    document.documentElement.style.setProperty('--accent', '#2563eb');
    let totalMastered = 0;
    let totalWrong = 0;
    let totalExams = 0;
    for (const s of DATA.subjects) {
      const st = subjectStats(s);
      totalMastered += st.mastered;
      totalWrong += st.wrong;
      totalExams += (store.history[s.id] || []).length;
    }

    const cardsHtml = DATA.subjects.map((s) => {
      const st = subjectStats(s);
      const pct = st.total ? Math.round((st.mastered / st.total) * 100) : 0;
      const hist = store.history[s.id] || [];
      const best = hist.length ? Math.max(...hist.map((h) => h.score10)).toFixed(2) : '—';
      const wkCounts = {};
      for (const q of s.questions) wkCounts[q.week] = (wkCounts[q.week] || 0) + 1;

      const weekChips = s.weeks
        .map((w) => `<button class="week-chip" data-quick-practice="${s.id}" data-week="${w}">Tuần ${w} (${wkCounts[w]})</button>`)
        .join('');

      return `
        <article class="card subj-card" style="--card-accent:${s.accent}">
          <div class="subj-card-head">
            <div>
              <h3>${esc(s.name)}</h3>
              <div class="subj-meta">${s.count} câu hỏi · ${s.weeks.length} tuần · Điểm cao nhất: <strong>${best}</strong></div>
            </div>
            <span class="badge" style="color:${s.accent};border-color:${s.accent}">${pct}%</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;font-size:0.83rem;">
            <span class="badge badge-ok">Đã thuộc: ${st.mastered}/${st.total}</span>
            <span class="badge ${st.wrong ? 'badge-bad' : ''}">Cần ôn lại: ${st.wrong}</span>
            <span class="badge">Đã thi: ${hist.length} lần</span>
          </div>
          <div>
            <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px;font-weight:600;">Ôn nhanh theo tuần:</div>
            <div class="week-chips">${weekChips}</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:6px;">
            <button class="btn btn-primary" style="background:${s.accent};flex:1" data-open="${s.id}" data-mode="practice">📖 Luyện tập</button>
            <button class="btn btn-outline" style="flex:1" data-open="${s.id}" data-mode="exam">⏱️ Kiểm tra môn này</button>
          </div>
          <div style="display:flex;gap:8px;">
            <button class="btn btn-ghost btn-sm" style="flex:1" data-open="${s.id}" data-mode="flashcard">🃏 Flashcard</button>
            <button class="btn btn-ghost btn-sm" style="flex:1" data-open="${s.id}" data-mode="bank">📚 Xem đủ ${s.count} câu</button>
          </div>
        </article>
      `;
    }).join('');

    return `
      <section class="hero">
        <div>
          <h2>Hệ thống Ôn Tập & Kiểm Tra Riêng Từng Môn</h2>
          <p>Trích xuất đầy đủ 100% từ 3 tài liệu gốc (<strong>${DATA.totalQuestions} câu hỏi</strong>). Chọn từng môn bên dưới để luyện theo tuần, học Flashcard hoặc làm đề kiểm tra tách riêng.</p>
        </div>
        <div class="stat-row">
          <div class="stat-box"><div class="stat-val">${DATA.totalQuestions}</div><div class="stat-lbl">Tổng số câu</div></div>
          <div class="stat-box"><div class="stat-val" style="color:var(--ok)">${totalMastered}</div><div class="stat-lbl">Đã thuộc</div></div>
          <div class="stat-box"><div class="stat-val" style="color:var(--bad)">${totalWrong}</div><div class="stat-lbl">Hay sai</div></div>
          <div class="stat-box"><div class="stat-val">${totalExams}</div><div class="stat-lbl">Bài kiểm tra</div></div>
        </div>
      </section>
      <section class="grid-3">${cardsHtml}</section>
    `;
  }

  // Render Subject Shell
  function renderSubjectView() {
    const subj = getSubject(state.subjectId);
    const st = subjectStats(subj);
    const modes = [
      { id: 'practice', label: '📖 Luyện tập' },
      { id: 'exam', label: `⏱️ Kiểm tra riêng môn ${subj.shortName}` },
      { id: 'flashcard', label: '🃏 Flashcard' },
      { id: 'bank', label: `📚 Ngân hàng (${subj.count} câu)` },
    ];
    const modeHtml = modes
      .map((m) => `<button class="mode-btn ${state.mode === m.id ? 'active' : ''}" data-mode-switch="${m.id}">${m.label}</button>`)
      .join('');

    let body = '';
    if (state.mode === 'practice') body = renderPractice(subj);
    else if (state.mode === 'exam') body = renderExam(subj);
    else if (state.mode === 'flashcard') body = renderFlashcard(subj);
    else if (state.mode === 'bank') body = renderBank(subj);

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
        <div>
          <h2 style="margin:0;font-size:1.3rem;">${esc(subj.name)}</h2>
          <div style="font-size:0.86rem;color:var(--text-muted);">Tổng: <strong>${subj.count}</strong> câu · Đã thuộc: <strong style="color:var(--ok)">${st.mastered}</strong> · Câu sai: <strong style="color:var(--bad)">${st.wrong}</strong></div>
        </div>
      </div>
      <div class="mode-bar">${modeHtml}</div>
      ${body}
    `;
  }

  // 1) PRACTICE MODE
  function renderPractice(subj) {
    const p = state.practice;
    const wkCounts = {};
    for (const q of subj.questions) wkCounts[q.week] = (wkCounts[q.week] || 0) + 1;
    const wrongCnt = subj.questions.filter((q) => store.wrong[q.id]).length;
    const unseenCnt = subj.questions.filter((q) => !store.mastered[q.id]).length;

    const weekOpts = [
      `<option value="all" ${p.week === 'all' ? 'selected' : ''}>Tất cả các tuần (${subj.count} câu)</option>`,
      `<option value="wrong" ${p.week === 'wrong' ? 'selected' : ''}>Chỉ câu hay sai (${wrongCnt} câu)</option>`,
      `<option value="unseen" ${p.week === 'unseen' ? 'selected' : ''}>Câu chưa thuộc (${unseenCnt} câu)</option>`,
      ...subj.weeks.map((w) => `<option value="${w}" ${String(p.week) === String(w) ? 'selected' : ''}>Tuần ${w} (${wkCounts[w]} câu)</option>`),
    ].join('');

    const lsdToggle = subj.id === 'lsd'
      ? `<select id="pracLsdFormat" title="Hình thức luyện Lịch sử Đảng">
           <option value="mcq" ${p.lsdFormat === 'mcq' ? 'selected' : ''}>Trắc nghiệm 4 đáp án</option>
           <option value="type" ${p.lsdFormat === 'type' ? 'selected' : ''}>Tự gõ / Tự kiểm tra</option>
         </select>`
      : '';

    const toolbar = `
      <div class="toolbar">
        <select id="pracWeek">${weekOpts}</select>
        ${lsdToggle}
        <label class="toggle-label"><input type="checkbox" id="pracShuffleQ" ${p.shuffleQ ? 'checked' : ''}/> Trộn câu</label>
        <label class="toggle-label"><input type="checkbox" id="pracShuffleOpt" ${p.shuffleOpt ? 'checked' : ''}/> Trộn đáp án</label>
        <label class="toggle-label"><input type="checkbox" id="pracInstant" ${p.instant ? 'checked' : ''}/> Chấm ngay</label>
        <button class="btn btn-outline btn-sm" id="pracRestart" style="margin-left:auto">↻ Làm lại lượt này</button>
      </div>
    `;

    if (!p.list.length) {
      return `${toolbar}<div class="card empty-state">Không có câu hỏi nào khớp bộ lọc này. Hãy chọn tuần khác hoặc "Tất cả các tuần".</div>`;
    }

    const q = p.list[p.index];
    const resp = p.responses[q.id] || {};
    const isMcqMode = (q.type === 'mcq') || (q.type === 'lsd' && p.lsdFormat === 'mcq');

    let bodyHtml = '';
    if (isMcqMode) {
      const orderMap = {};
      if (resp.optionOrder) orderMap[q.id] = resp.optionOrder;
      const order = getOptionOrder(q, p.shuffleOpt, orderMap);
      resp.optionOrder = order;
      p.responses[q.id] = resp;

      const locked = p.instant && resp.selectedIdx !== undefined;
      bodyHtml = `<div class="options-list">` + order.map((origIdx, dispIdx) => {
        let cls = 'option-btn';
        if (locked || resp.revealed) {
          if (origIdx === q.answer) cls += ' correct';
          else if (resp.selectedIdx === origIdx) cls += ' wrong';
        } else if (resp.selectedIdx === origIdx) {
          cls += ' selected';
        }
        return `<button class="${cls}" data-prac-opt="${origIdx}" ${locked ? 'disabled' : ''}>
          <span class="option-letter">${LETTERS[dispIdx]}</span>
          <span>${esc(q.options[origIdx])}</span>
        </button>`;
      }).join('') + `</div>`;

      if ((locked || resp.revealed) && q.fullText) {
        bodyHtml += `<div class="answer-reveal ${resp.isCorrect === false ? 'wrong-box' : ''}">
          <strong>Đáp án chuẩn:</strong> ${esc(q.answerText)}<br/>
          <span style="color:var(--text-muted);font-size:0.88rem;">Nguyên văn: ${esc(q.fullText)}</span>
        </div>`;
      }
    } else {
      // Short answer / Fill-in-the-blank / LSD typed mode
      const placeholder = q.blanks && q.blanks.length > 1
        ? `Nhập ${q.blanks.length} cụm từ cần điền (cách nhau bằng dấu phẩy hoặc khoảng trắng)...`
        : 'Nhập câu trả lời của bạn rồi nhấn Enter hoặc Kiểm tra...';
      bodyHtml = `
        <div class="fill-box">
          <input type="text" class="fill-input" id="pracShortInput" value="${esc(resp.text || '')}" placeholder="${esc(placeholder)}" autocomplete="off" />
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" id="pracCheckShort">✓ Kiểm tra</button>
            <button class="btn btn-outline btn-sm" id="pracRevealShort">👁 Hiện đáp án</button>
            <button class="btn btn-ok btn-sm" id="pracMarkRight">Đã nhớ (Đúng)</button>
            <button class="btn btn-danger btn-sm" id="pracMarkWrong">Chưa nhớ (Sai)</button>
          </div>
        </div>
      `;
      if (resp.revealed) {
        const boxCls = resp.isCorrect === false ? 'answer-reveal wrong-box' : 'answer-reveal';
        bodyHtml += `<div class="${boxCls}">
          <strong>Đáp án:</strong> ${esc(q.answerText)}
          ${q.fullText ? `<div style="margin-top:4px;font-size:0.88rem;color:var(--text-muted)">Nguyên văn: ${esc(q.fullText)}</div>` : ''}
        </div>`;
      }
    }

    // Navigator dots
    const navDots = p.list.map((item, idx) => {
      const r = p.responses[item.id];
      let cls = 'nav-dot';
      if (idx === p.index) cls += ' current';
      if (r && r.isCorrect === true) cls += ' correct';
      else if (r && r.isCorrect === false) cls += ' wrong';
      else if (r && r.selectedIdx !== undefined) cls += ' answered';
      return `<button class="${cls}" data-prac-jump="${idx}">${idx + 1}</button>`;
    }).join('');

    const answeredCount = Object.values(p.responses).filter((r) => r.isCorrect !== undefined).length;
    const correctCount = Object.values(p.responses).filter((r) => r.isCorrect === true).length;

    return `
      ${toolbar}
      <div class="q-layout">
        <div class="card">
          <div class="q-header">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <span class="badge badge-accent">Câu ${p.index + 1} / ${p.list.length}</span>
              <span class="badge">Tuần ${q.week}</span>
              ${q.type === 'fill' ? '<span class="badge badge-warn">Điền khuyết</span>' : ''}
              ${q.type === 'short' ? '<span class="badge badge-warn">Tự luận ngắn</span>' : ''}
              ${store.wrong[q.id] ? '<span class="badge badge-bad">Hay sai</span>' : ''}
              ${store.mastered[q.id] ? '<span class="badge badge-ok">Đã thuộc</span>' : ''}
            </div>
            ${!p.instant && isMcqMode && !resp.revealed ? '<button class="btn btn-outline btn-sm" id="pracRevealMcq">👁 Hiện đáp án</button>' : ''}
          </div>
          <p class="q-text">${esc(q.question)}</p>
          ${bodyHtml}
          <div class="q-footer">
            <button class="btn btn-outline" id="pracPrev" ${p.index === 0 ? 'disabled' : ''}>← Câu trước</button>
            <div style="font-size:0.85rem;color:var(--text-muted)">Đúng phiên này: <strong>${correctCount}/${answeredCount}</strong></div>
            <button class="btn btn-primary" id="pracNext" ${p.index >= p.list.length - 1 ? 'disabled' : ''}>Câu tiếp →</button>
          </div>
          <div class="kbd-hint">Phím tắt: <kbd>A</kbd>-<kbd>D</kbd> hoặc <kbd>1</kbd>-<kbd>4</kbd> chọn đáp án · <kbd>←</kbd> <kbd>→</kbd> chuyển câu</div>
        </div>
        <aside class="card nav-panel">
          <div style="font-weight:700;margin-bottom:10px;font-size:0.9rem;">Danh sách câu (${p.list.length})</div>
          <div class="nav-grid">${navDots}</div>
        </aside>
      </div>
    `;
  }

  // 2) EXAM MODE (Strictly 1 subject)
  function renderExam(subj) {
    const ex = state.exam;
    if (ex.stage === 'config') return renderExamConfig(subj);
    if (ex.stage === 'running') return renderExamRunning(subj);
    return renderExamResult(subj);
  }

  function renderExamConfig(subj) {
    const ex = state.exam;
    const wkCounts = {};
    for (const q of subj.questions) wkCounts[q.week] = (wkCounts[q.week] || 0) + 1;

    const availCount = ex.selectedWeeks.length === 0
      ? subj.count
      : subj.questions.filter((q) => ex.selectedWeeks.includes(q.week)).length;

    const weekBtns = `
      <button class="choice-pill ${ex.selectedWeeks.length === 0 ? 'active' : ''}" data-ex-week="all">Tất cả (${subj.count} câu)</button>
      ${subj.weeks.map((w) => `
        <button class="choice-pill ${ex.selectedWeeks.includes(w) ? 'active' : ''}" data-ex-week="${w}">Tuần ${w} (${wkCounts[w]})</button>
      `).join('')}
    `;

    const countChoices = [20, 30, 40, 50, availCount].filter((v, i, a) => v > 0 && v <= availCount && a.indexOf(v) === i);
    const curCount = Math.min(ex.count, availCount);

    const timeChoices = [
      { m: 15, label: '15 phút' },
      { m: 30, label: '30 phút' },
      { m: 45, label: '45 phút' },
      { m: 60, label: '60 phút' },
      { m: 0, label: 'Không giới hạn' },
    ];

    const hist = (store.history[subj.id] || []).slice().reverse();
    const histHtml = hist.length
      ? `<div class="card" style="margin-top:18px;">
          <h3 style="margin:0 0 12px;font-size:1.02rem;">Lịch sử kiểm tra môn ${esc(subj.name)}</h3>
          <div style="overflow-x:auto;">
            <table class="history-table">
              <thead><tr><th>Thời điểm</th><th>Phạm vi</th><th>Đúng</th><th>Điểm / 10</th><th>Thời gian</th></tr></thead>
              <tbody>
                ${hist.slice(0, 10).map((h) => `
                  <tr>
                    <td>${esc(h.date)}</td>
                    <td>${esc(h.scope)}</td>
                    <td>${h.correct}/${h.total}</td>
                    <td><strong style="color:${h.score10 >= 5 ? 'var(--ok)' : 'var(--bad)'}">${h.score10.toFixed(2)}</strong></td>
                    <td>${formatTime(h.elapsedSec)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>`
      : '';

    return `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:16px;">
          <div>
            <h3 style="margin:0;">Cấu hình bài kiểm tra riêng môn: ${esc(subj.name)}</h3>
            <p style="margin:4px 0 0;color:var(--text-muted);font-size:0.88rem;">Đề thi chỉ lấy câu hỏi thuộc môn <strong>${esc(subj.name)}</strong>, chấm điểm thang 10 và phân tích chi tiết theo từng tuần.</p>
          </div>
          <span class="badge badge-accent">Tối đa ${availCount} câu</span>
        </div>

        <div class="config-group">
          <label class="cfg-label">1. Chọn phạm vi tuần (nhấn nhiều tuần để gộp):</label>
          <div class="choice-pills">${weekBtns}</div>
        </div>

        <div class="config-group">
          <label class="cfg-label">2. Số lượng câu hỏi:</label>
          <div class="choice-pills">
            ${countChoices.map((c) => `
              <button class="choice-pill ${curCount === c ? 'active' : ''}" data-ex-count="${c}">
                ${c === availCount ? `Toàn bộ (${c} câu)` : `${c} câu`}
              </button>
            `).join('')}
          </div>
        </div>

        <div class="config-group">
          <label class="cfg-label">3. Thời gian làm bài:</label>
          <div class="choice-pills">
            ${timeChoices.map((t) => `
              <button class="choice-pill ${ex.minutes === t.m ? 'active' : ''}" data-ex-time="${t.m}">${t.label}</button>
            `).join('')}
          </div>
        </div>

        <div class="config-group">
          <label class="toggle-label"><input type="checkbox" id="exShuffleOpt" ${ex.shuffleOpt ? 'checked' : ''}/> Trộn thứ tự đáp án A/B/C/D</label>
        </div>

        <button class="btn btn-primary btn-lg" id="btnStartExam">🚀 Bắt đầu kiểm tra (${curCount} câu)</button>
      </div>
      ${histHtml}
    `;
  }

  function startExam(subj) {
    const ex = state.exam;
    let pool = ex.selectedWeeks.length === 0
      ? subj.questions.slice()
      : subj.questions.filter((q) => ex.selectedWeeks.includes(q.week));
    pool = shuffleArr(pool);
    const cnt = Math.min(ex.count, pool.length);
    ex.questions = pool.slice(0, cnt);
    ex.optionOrders = {};
    for (const q of ex.questions) {
      if (q.options) getOptionOrder(q, ex.shuffleOpt, ex.optionOrders);
    }
    ex.answers = {};
    ex.flagged = {};
    ex.index = 0;
    ex.startedAt = Date.now();
    ex.endsAt = ex.minutes > 0 ? ex.startedAt + ex.minutes * 60 * 1000 : 0;
    ex.result = null;
    ex.stage = 'running';

    stopExamTimer();
    if (ex.minutes > 0) {
      ex.timerId = setInterval(() => {
        const rem = Math.ceil((ex.endsAt - Date.now()) / 1000);
        const timerEl = document.getElementById('examTimerVal');
        const boxEl = document.getElementById('examTimerBox');
        if (timerEl) timerEl.textContent = formatTime(rem);
        if (boxEl && rem <= 60) boxEl.classList.add('urgent');
        if (rem <= 0) {
          stopExamTimer();
          showToast('Hết giờ! Hệ thống tự động nộp bài.');
          submitExam(subj);
        }
      }, 500);
    }
    renderAll();
  }

  function renderExamRunning(subj) {
    const ex = state.exam;
    const q = ex.questions[ex.index];
    const ans = ex.answers[q.id] || {};
    const isFlagged = !!ex.flagged[q.id];

    const remSec = ex.minutes > 0 ? Math.max(0, Math.ceil((ex.endsAt - Date.now()) / 1000)) : 0;
    const timerHtml = ex.minutes > 0
      ? `<div class="timer-box ${remSec <= 60 ? 'urgent' : ''}" id="examTimerBox">
           <div style="font-size:0.78rem;color:var(--text-muted)">Thời gian còn lại</div>
           <div class="timer-val" id="examTimerVal">${formatTime(remSec)}</div>
         </div>`
      : `<div class="timer-box"><div style="font-size:0.82rem;color:var(--text-muted)">Không giới hạn thời gian</div></div>`;

    let bodyHtml = '';
    if (q.options && q.options.length) {
      const order = ex.optionOrders[q.id] || q.options.map((_, i) => i);
      bodyHtml = `<div class="options-list">` + order.map((origIdx, dispIdx) => {
        const sel = ans.selectedIdx === origIdx ? 'selected' : '';
        return `<button class="option-btn ${sel}" data-ex-opt="${origIdx}">
          <span class="option-letter">${LETTERS[dispIdx]}</span>
          <span>${esc(q.options[origIdx])}</span>
        </button>`;
      }).join('') + `</div>`;
    } else {
      bodyHtml = `<div class="fill-box">
        <input type="text" class="fill-input" id="exShortInput" value="${esc(ans.text || '')}" placeholder="Nhập câu trả lời của bạn..." autocomplete="off" />
      </div>`;
    }

    const doneCount = ex.questions.filter((item) => {
      const a = ex.answers[item.id];
      return a && (a.selectedIdx !== undefined || (a.text && a.text.trim().length > 0));
    }).length;

    const navDots = ex.questions.map((item, idx) => {
      const a = ex.answers[item.id];
      const hasAns = a && (a.selectedIdx !== undefined || (a.text && a.text.trim().length > 0));
      let cls = 'nav-dot';
      if (idx === ex.index) cls += ' current';
      if (hasAns) cls += ' answered';
      if (ex.flagged[item.id]) cls += ' flagged';
      return `<button class="${cls}" data-ex-jump="${idx}">${idx + 1}</button>`;
    }).join('');

    return `
      <div class="q-layout">
        <div class="card">
          <div class="q-header">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <span class="badge badge-accent">Câu ${ex.index + 1} / ${ex.questions.length}</span>
              <span class="badge">Tuần ${q.week}</span>
              <span class="badge">${esc(subj.shortName)}</span>
            </div>
            <button class="btn btn-sm ${isFlagged ? 'btn-outline' : 'btn-ghost'}" id="exFlagBtn" style="${isFlagged ? 'border-color:var(--warn);color:var(--warn)' : ''}">
              ${isFlagged ? '🚩 Đã đánh dấu' : '⚑ Đánh dấu xem lại'}
            </button>
          </div>
          <p class="q-text">${esc(q.question)}</p>
          ${bodyHtml}
          <div class="q-footer">
            <button class="btn btn-outline" id="exPrev" ${ex.index === 0 ? 'disabled' : ''}>← Câu trước</button>
            <div style="font-size:0.85rem;color:var(--text-muted)">Đã làm: <strong>${doneCount}/${ex.questions.length}</strong></div>
            <button class="btn btn-primary" id="exNext" ${ex.index >= ex.questions.length - 1 ? 'disabled' : ''}>Câu tiếp →</button>
          </div>
        </div>
        <aside class="card nav-panel">
          ${timerHtml}
          <div style="font-weight:700;margin-bottom:8px;font-size:0.88rem;">Phiếu trả lời (${doneCount}/${ex.questions.length})</div>
          <div class="nav-grid" style="margin-bottom:14px;">${navDots}</div>
          <button class="btn btn-ok" style="width:100%" id="btnSubmitExam">✓ Nộp bài kiểm tra</button>
        </aside>
      </div>
    `;
  }

  function submitExam(subj) {
    stopExamTimer();
    const ex = state.exam;
    const elapsedSec = Math.max(1, Math.round((Date.now() - ex.startedAt) / 1000));
    let correct = 0;
    const byWeek = {};
    const details = [];

    for (const q of ex.questions) {
      const a = ex.answers[q.id] || {};
      let ok = false;
      if (q.options && q.options.length) {
        ok = a.selectedIdx === q.answer;
      } else {
        ok = checkShortAnswer(a.text || '', q);
      }
      if (ok) {
        correct++;
        store.mastered[q.id] = true;
        delete store.wrong[q.id];
      } else {
        store.wrong[q.id] = true;
      }
      if (!byWeek[q.week]) byWeek[q.week] = { total: 0, correct: 0 };
      byWeek[q.week].total++;
      if (ok) byWeek[q.week].correct++;
      details.push({ q, a, ok });
    }

    const total = ex.questions.length;
    const score10 = total ? (correct / total) * 10 : 0;
    const scope = ex.selectedWeeks.length === 0
      ? 'Toàn bộ môn'
      : 'Tuần ' + ex.selectedWeeks.slice().sort((a, b) => a - b).join(', ');

    if (!store.history[subj.id]) store.history[subj.id] = [];
    store.history[subj.id].push({
      date: new Date().toLocaleString('vi-VN'),
      scope,
      correct,
      total,
      score10,
      elapsedSec,
    });
    saveStore();

    ex.result = { correct, total, score10, elapsedSec, byWeek, details, scope };
    ex.reviewFilter = 'all';
    ex.stage = 'result';
    renderAll();
  }

  function renderExamResult(subj) {
    const ex = state.exam;
    const res = ex.result;
    const pct = res.total ? Math.round((res.correct / res.total) * 100) : 0;

    const weekBars = Object.keys(res.byWeek)
      .map(Number)
      .sort((a, b) => a - b)
      .map((w) => {
        const bw = res.byWeek[w];
        const wp = Math.round((bw.correct / bw.total) * 100);
        return `
          <div class="week-bar-row">
            <strong>Tuần ${w}</strong>
            <div class="progress-track"><div class="progress-fill" style="width:${wp}%;background:${wp >= 70 ? 'var(--ok)' : wp >= 50 ? 'var(--warn)' : 'var(--bad)'}"></div></div>
            <span style="text-align:right">${bw.correct}/${bw.total} (${wp}%)</span>
          </div>
        `;
      }).join('');

    const filtered = res.details.filter((d) => {
      if (ex.reviewFilter === 'wrong') return !d.ok;
      if (ex.reviewFilter === 'correct') return d.ok;
      return true;
    });

    const reviewHtml = filtered.map((d, idx) => {
      const { q, a, ok } = d;
      let ansDetail = '';
      if (q.options && q.options.length) {
        const order = ex.optionOrders[q.id] || q.options.map((_, i) => i);
        ansDetail = order.map((origIdx, dispIdx) => {
          let cls = 'bank-opt';
          let mark = '';
          if (origIdx === q.answer) { cls += ' is-ans'; mark = ' ✓'; }
          else if (a.selectedIdx === origIdx) { cls += '" style="background:var(--bad-soft);color:var(--bad);font-weight:700'; mark = ' ✗ (Bạn chọn)'; }
          return `<div class="${cls}"><strong>${LETTERS[dispIdx]}.</strong> ${esc(q.options[origIdx])}${mark}</div>`;
        }).join('');
        if (a.selectedIdx === undefined) {
          ansDetail += `<div style="font-size:0.84rem;color:var(--bad);margin-top:4px;">Bạn chưa chọn đáp án.</div>`;
        }
      } else {
        ansDetail = `
          <div style="font-size:0.9rem;">Bạn nhập: <strong>${esc(a.text || '(Bỏ trống)')}</strong></div>
          <div class="bank-opt is-ans" style="margin-top:4px;">Đáp án đúng: ${esc(q.answerText)}</div>
        `;
      }
      return `
        <div class="bank-item" style="border-left:4px solid ${ok ? 'var(--ok)' : 'var(--bad)'}">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span class="badge ${ok ? 'badge-ok' : 'badge-bad'}">${ok ? 'Đúng' : 'Sai'}</span>
            <span class="badge">Tuần ${q.week}</span>
          </div>
          <div class="bank-item-q">${esc(q.question)}</div>
          ${ansDetail}
        </div>
      `;
    }).join('');

    return `
      <div class="card" style="margin-bottom:18px;">
        <div class="score-hero">
          <div style="font-size:0.9rem;color:var(--text-muted);margin-bottom:6px;">Kết quả kiểm tra môn <strong>${esc(subj.name)}</strong> (${esc(res.scope)})</div>
          <div class="score-big">${res.score10.toFixed(2)} <span style="font-size:1.3rem;color:var(--text-muted)">/ 10</span></div>
          <div style="margin-top:10px;display:flex;justify-content:center;gap:14px;flex-wrap:wrap;font-size:0.94rem;">
            <span>Đúng: <strong style="color:var(--ok)">${res.correct}/${res.total}</strong> (${pct}%)</span>
            <span>Sai: <strong style="color:var(--bad)">${res.total - res.correct}</strong></span>
            <span>Thời gian: <strong>${formatTime(res.elapsedSec)}</strong></span>
          </div>
          <div style="margin-top:16px;display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
            <button class="btn btn-primary" id="btnNewExam">↻ Làm đề mới môn này</button>
            ${res.total - res.correct > 0 ? '<button class="btn btn-outline" id="btnPracticeWrong">📖 Ôn ngay các câu sai</button>' : ''}
          </div>
        </div>
        <h4 style="margin:0 0 10px;">Thống kê theo tuần</h4>
        ${weekBars}
      </div>

      <div class="toolbar">
        <strong>Xem lại chi tiết:</strong>
        <button class="choice-pill ${ex.reviewFilter === 'all' ? 'active' : ''}" data-rev-filter="all">Tất cả (${res.total})</button>
        <button class="choice-pill ${ex.reviewFilter === 'wrong' ? 'active' : ''}" data-rev-filter="wrong">Câu sai (${res.total - res.correct})</button>
        <button class="choice-pill ${ex.reviewFilter === 'correct' ? 'active' : ''}" data-rev-filter="correct">Câu đúng (${res.correct})</button>
      </div>
      <div>${reviewHtml || '<div class="card empty-state">Không có câu nào trong mục này.</div>'}</div>
    `;
  }

  // 3) FLASHCARD MODE
  function renderFlashcard(subj) {
    const fl = state.flash;
    const wkCounts = {};
    for (const q of subj.questions) wkCounts[q.week] = (wkCounts[q.week] || 0) + 1;
    const wrongCnt = subj.questions.filter((q) => store.wrong[q.id]).length;

    const toolbar = `
      <div class="toolbar">
        <select id="flashWeek">
          <option value="all" ${fl.week === 'all' ? 'selected' : ''}>Tất cả các tuần (${subj.count} thẻ)</option>
          <option value="wrong" ${fl.week === 'wrong' ? 'selected' : ''}>Chỉ câu hay sai (${wrongCnt} thẻ)</option>
          ${subj.weeks.map((w) => `<option value="${w}" ${String(fl.week) === String(w) ? 'selected' : ''}>Tuần ${w} (${wkCounts[w]} thẻ)</option>`).join('')}
        </select>
        <label class="toggle-label"><input type="checkbox" id="flashShuffle" ${fl.shuffle ? 'checked' : ''}/> Trộn thẻ</label>
        <span style="margin-left:auto;font-size:0.86rem;color:var(--text-muted)">Thẻ <strong>${fl.list.length ? fl.index + 1 : 0}/${fl.list.length}</strong></span>
      </div>
    `;

    if (!fl.list.length) {
      return `${toolbar}<div class="card empty-state">Không có thẻ nào trong bộ lọc này.</div>`;
    }

    const q = fl.list[fl.index];
    const correctAnswerText = q.options && q.options.length ? q.options[q.answer] : q.answerText;

    return `
      ${toolbar}
      <div class="card flashcard" id="flashCardBox" role="button" tabindex="0">
        <div style="display:flex;gap:6px;margin-bottom:14px;">
          <span class="badge badge-accent">Tuần ${q.week}</span>
          ${store.mastered[q.id] ? '<span class="badge badge-ok">Đã thuộc</span>' : ''}
          ${store.wrong[q.id] ? '<span class="badge badge-bad">Cần ôn</span>' : ''}
        </div>
        <div style="font-size:1.15rem;font-weight:700;white-space:pre-line;max-width:760px;">${esc(q.question)}</div>
        ${fl.flipped
          ? `<div class="flashcard-ans">
               <div>✓ ${esc(correctAnswerText)}</div>
               ${q.fullText ? `<div style="font-weight:400;font-size:0.88rem;color:var(--text-muted);margin-top:6px;">${esc(q.fullText)}</div>` : ''}
             </div>`
          : `<div style="margin-top:20px;font-size:0.85rem;color:var(--text-muted);">Nhấn vào thẻ hoặc phím <kbd>Space</kbd> để lật xem đáp án</div>`
        }
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap;">
        <button class="btn btn-outline" id="flashPrev" ${fl.index === 0 ? 'disabled' : ''}>← Thẻ trước</button>
        <div style="display:flex;gap:8px;">
          <button class="btn btn-danger btn-sm" id="flashMarkWrong">✗ Cần ôn lại</button>
          <button class="btn btn-ok btn-sm" id="flashMarkOk">✓ Đã thuộc</button>
        </div>
        <button class="btn btn-primary" id="flashNext" ${fl.index >= fl.list.length - 1 ? 'disabled' : ''}>Thẻ tiếp →</button>
      </div>
    `;
  }

  // 4) FULL BANK BROWSER
  function renderBank(subj) {
    const bk = state.bank;
    const wkCounts = {};
    for (const q of subj.questions) wkCounts[q.week] = (wkCounts[q.week] || 0) + 1;

    const qNorm = normText(bk.query);
    const filtered = subj.questions.filter((q) => {
      if (bk.week !== 'all' && q.week !== Number(bk.week)) return false;
      if (!qNorm) return true;
      const hay = normText(q.question + ' ' + (q.answerText || '') + ' ' + (q.options ? q.options.join(' ') : ''));
      return hay.includes(qNorm);
    });

    const toolbar = `
      <div class="toolbar">
        <select id="bankWeek">
          <option value="all" ${bk.week === 'all' ? 'selected' : ''}>Tất cả các tuần (${subj.count} câu)</option>
          ${subj.weeks.map((w) => `<option value="${w}" ${String(bk.week) === String(w) ? 'selected' : ''}>Tuần ${w} (${wkCounts[w]} câu)</option>`).join('')}
        </select>
        <input type="search" id="bankSearch" value="${esc(bk.query)}" placeholder="Tìm từ khóa trong môn ${esc(subj.shortName)}..." style="flex:1;min-width:200px;" />
        <label class="toggle-label"><input type="checkbox" id="bankShowAns" ${bk.showAnswers ? 'checked' : ''}/> Hiện đáp án</label>
        <span class="badge badge-accent">Hiển thị ${filtered.length} / ${subj.count} câu</span>
      </div>
    `;

    const listHtml = filtered.map((q, idx) => {
      let optsHtml = '';
      if (q.type === 'mcq') {
        optsHtml = q.options.map((opt, oi) => {
          const isAns = bk.showAnswers && oi === q.answer;
          return `<div class="bank-opt ${isAns ? 'is-ans' : ''}"><strong>${LETTERS[oi]}.</strong> ${esc(opt)}${isAns ? ' ✓' : ''}</div>`;
        }).join('');
      } else if (q.type === 'lsd') {
        optsHtml = bk.showAnswers
          ? `<div class="bank-opt is-ans">✓ Đáp án: ${esc(q.answerText)}</div>
             <div style="font-size:0.84rem;color:var(--text-muted);margin-top:3px;">Nguyên văn: ${esc(q.fullText)}</div>`
          : `<div style="font-size:0.84rem;color:var(--text-muted)">(Đáp án đang ẩn)</div>`;
      } else {
        optsHtml = bk.showAnswers
          ? `<div class="bank-opt is-ans">✓ Đáp án: ${esc(q.answerText)}</div>`
          : `<div style="font-size:0.84rem;color:var(--text-muted)">(Đáp án đang ẩn)</div>`;
      }

      return `
        <div class="bank-item">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span class="badge">#${idx + 1}</span>
            <span class="badge badge-accent">Tuần ${q.week}</span>
            ${store.mastered[q.id] ? '<span class="badge badge-ok">Đã thuộc</span>' : ''}
            ${store.wrong[q.id] ? '<span class="badge badge-bad">Hay sai</span>' : ''}
          </div>
          <div class="bank-item-q">${esc(q.question)}</div>
          ${optsHtml}
        </div>
      `;
    }).join('');

    return `${toolbar}<div>${listHtml || '<div class="card empty-state">Không tìm thấy câu hỏi nào phù hợp.</div>'}</div>`;
  }

  // Main render + event binding
  function renderAll() {
    applyTheme();
    renderSubjectTabs();
    const main = document.getElementById('appMain');
    main.innerHTML = state.view === 'home' ? renderHome() : renderSubjectView();
    bindViewEvents();
  }

  function bindViewEvents() {
    const main = document.getElementById('appMain');

    // Home triggers
    main.querySelectorAll('[data-open]').forEach((btn) => {
      btn.addEventListener('click', () => openSubject(btn.dataset.open, btn.dataset.mode, 'all'));
    });
    main.querySelectorAll('[data-quick-practice]').forEach((btn) => {
      btn.addEventListener('click', () => openSubject(btn.dataset.quickPractice, 'practice', Number(btn.dataset.week)));
    });

    // Mode switch
    main.querySelectorAll('[data-mode-switch]').forEach((btn) => {
      btn.addEventListener('click', () => openSubject(state.subjectId, btn.dataset.modeSwitch, 'all'));
    });

    // Practice events
    const pracWeek = document.getElementById('pracWeek');
    if (pracWeek) {
      pracWeek.addEventListener('change', (e) => {
        const v = e.target.value;
        state.practice.week = (v === 'all' || v === 'wrong' || v === 'unseen') ? v : Number(v);
        rebuildPracticeList();
        renderAll();
      });
    }
    const pracLsd = document.getElementById('pracLsdFormat');
    if (pracLsd) {
      pracLsd.addEventListener('change', (e) => {
        state.practice.lsdFormat = e.target.value;
        state.practice.responses = {};
        renderAll();
      });
    }
    const pracShuffleQ = document.getElementById('pracShuffleQ');
    if (pracShuffleQ) {
      pracShuffleQ.addEventListener('change', (e) => {
        state.practice.shuffleQ = e.target.checked;
        rebuildPracticeList();
        renderAll();
      });
    }
    const pracShuffleOpt = document.getElementById('pracShuffleOpt');
    if (pracShuffleOpt) {
      pracShuffleOpt.addEventListener('change', (e) => {
        state.practice.shuffleOpt = e.target.checked;
        state.practice.responses = {};
        renderAll();
      });
    }
    const pracInstant = document.getElementById('pracInstant');
    if (pracInstant) {
      pracInstant.addEventListener('change', (e) => {
        state.practice.instant = e.target.checked;
        renderAll();
      });
    }
    const pracRestart = document.getElementById('pracRestart');
    if (pracRestart) {
      pracRestart.addEventListener('click', () => {
        rebuildPracticeList();
        showToast('Đã làm mới lượt luyện tập');
        renderAll();
      });
    }

    main.querySelectorAll('[data-prac-opt]').forEach((btn) => {
      btn.addEventListener('click', () => handlePracticeSelect(Number(btn.dataset.pracOpt)));
    });
    main.querySelectorAll('[data-prac-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.practice.index = Number(btn.dataset.pracJump);
        renderAll();
      });
    });
    const pracPrev = document.getElementById('pracPrev');
    if (pracPrev) pracPrev.addEventListener('click', () => { state.practice.index--; renderAll(); });
    const pracNext = document.getElementById('pracNext');
    if (pracNext) pracNext.addEventListener('click', () => { state.practice.index++; renderAll(); });

    const pracRevealMcq = document.getElementById('pracRevealMcq');
    if (pracRevealMcq) {
      pracRevealMcq.addEventListener('click', () => {
        const q = state.practice.list[state.practice.index];
        const r = state.practice.responses[q.id] || {};
        r.revealed = true;
        if (r.selectedIdx !== undefined) {
          r.isCorrect = r.selectedIdx === q.answer;
          updateMastery(q.id, r.isCorrect);
        }
        state.practice.responses[q.id] = r;
        renderAll();
      });
    }

    const pracShortInput = document.getElementById('pracShortInput');
    if (pracShortInput) {
      pracShortInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handlePracticeShortCheck(pracShortInput.value);
        }
      });
    }
    const pracCheckShort = document.getElementById('pracCheckShort');
    if (pracCheckShort) {
      pracCheckShort.addEventListener('click', () => {
        const inp = document.getElementById('pracShortInput');
        handlePracticeShortCheck(inp ? inp.value : '');
      });
    }
    const pracRevealShort = document.getElementById('pracRevealShort');
    if (pracRevealShort) {
      pracRevealShort.addEventListener('click', () => {
        const q = state.practice.list[state.practice.index];
        const inp = document.getElementById('pracShortInput');
        const r = state.practice.responses[q.id] || {};
        r.text = inp ? inp.value : '';
        r.revealed = true;
        state.practice.responses[q.id] = r;
        renderAll();
      });
    }
    const pracMarkRight = document.getElementById('pracMarkRight');
    if (pracMarkRight) {
      pracMarkRight.addEventListener('click', () => {
        const q = state.practice.list[state.practice.index];
        const r = state.practice.responses[q.id] || {};
        r.revealed = true;
        r.isCorrect = true;
        state.practice.responses[q.id] = r;
        updateMastery(q.id, true);
        renderAll();
      });
    }
    const pracMarkWrong = document.getElementById('pracMarkWrong');
    if (pracMarkWrong) {
      pracMarkWrong.addEventListener('click', () => {
        const q = state.practice.list[state.practice.index];
        const r = state.practice.responses[q.id] || {};
        r.revealed = true;
        r.isCorrect = false;
        state.practice.responses[q.id] = r;
        updateMastery(q.id, false);
        renderAll();
      });
    }

    // Exam Config events
    main.querySelectorAll('[data-ex-week]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.exWeek;
        if (v === 'all') {
          state.exam.selectedWeeks = [];
        } else {
          const w = Number(v);
          const idx = state.exam.selectedWeeks.indexOf(w);
          if (idx >= 0) state.exam.selectedWeeks.splice(idx, 1);
          else state.exam.selectedWeeks.push(w);
        }
        renderAll();
      });
    });
    main.querySelectorAll('[data-ex-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.exam.count = Number(btn.dataset.exCount);
        renderAll();
      });
    });
    main.querySelectorAll('[data-ex-time]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.exam.minutes = Number(btn.dataset.exTime);
        renderAll();
      });
    });
    const exShuffleOpt = document.getElementById('exShuffleOpt');
    if (exShuffleOpt) {
      exShuffleOpt.addEventListener('change', (e) => {
        state.exam.shuffleOpt = e.target.checked;
      });
    }
    const btnStartExam = document.getElementById('btnStartExam');
    if (btnStartExam) {
      btnStartExam.addEventListener('click', () => startExam(getSubject(state.subjectId)));
    }

    // Exam Running events
    main.querySelectorAll('[data-ex-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = state.exam.questions[state.exam.index];
        state.exam.answers[q.id] = { selectedIdx: Number(btn.dataset.exOpt) };
        renderAll();
      });
    });
    const exShortInput = document.getElementById('exShortInput');
    if (exShortInput) {
      exShortInput.addEventListener('input', (e) => {
        const q = state.exam.questions[state.exam.index];
        state.exam.answers[q.id] = { text: e.target.value };
      });
    }
    main.querySelectorAll('[data-ex-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.exam.index = Number(btn.dataset.exJump);
        renderAll();
      });
    });
    const exPrev = document.getElementById('exPrev');
    if (exPrev) exPrev.addEventListener('click', () => { state.exam.index--; renderAll(); });
    const exNext = document.getElementById('exNext');
    if (exNext) exNext.addEventListener('click', () => { state.exam.index++; renderAll(); });
    const exFlagBtn = document.getElementById('exFlagBtn');
    if (exFlagBtn) {
      exFlagBtn.addEventListener('click', () => {
        const q = state.exam.questions[state.exam.index];
        if (state.exam.flagged[q.id]) delete state.exam.flagged[q.id];
        else state.exam.flagged[q.id] = true;
        renderAll();
      });
    }
    const btnSubmitExam = document.getElementById('btnSubmitExam');
    if (btnSubmitExam) {
      btnSubmitExam.addEventListener('click', () => {
        const ex = state.exam;
        const unanswered = ex.questions.filter((item) => {
          const a = ex.answers[item.id];
          return !a || (a.selectedIdx === undefined && !(a.text && a.text.trim()));
        }).length;
        const msg = unanswered > 0
          ? `Bạn còn ${unanswered} câu chưa trả lời. Bạn có chắc muốn nộp bài ngay bây giờ?`
          : 'Bạn đã hoàn thành tất cả câu hỏi. Xác nhận nộp bài và chấm điểm?';
        confirmModal('Nộp bài kiểm tra?', msg, 'Nộp bài').then((ok) => {
          if (ok) submitExam(getSubject(state.subjectId));
        });
      });
    }

    // Exam Result events
    main.querySelectorAll('[data-rev-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.exam.reviewFilter = btn.dataset.revFilter;
        renderAll();
      });
    });
    const btnNewExam = document.getElementById('btnNewExam');
    if (btnNewExam) {
      btnNewExam.addEventListener('click', () => {
        state.exam.stage = 'config';
        renderAll();
      });
    }
    const btnPracticeWrong = document.getElementById('btnPracticeWrong');
    if (btnPracticeWrong) {
      btnPracticeWrong.addEventListener('click', () => openSubject(state.subjectId, 'practice', 'wrong'));
    }

    // Flashcard events
    const flashWeek = document.getElementById('flashWeek');
    if (flashWeek) {
      flashWeek.addEventListener('change', (e) => {
        const v = e.target.value;
        state.flash.week = (v === 'all' || v === 'wrong') ? v : Number(v);
        rebuildFlashList();
        renderAll();
      });
    }
    const flashShuffle = document.getElementById('flashShuffle');
    if (flashShuffle) {
      flashShuffle.addEventListener('change', (e) => {
        state.flash.shuffle = e.target.checked;
        rebuildFlashList();
        renderAll();
      });
    }
    const flashCardBox = document.getElementById('flashCardBox');
    if (flashCardBox) {
      flashCardBox.addEventListener('click', () => {
        state.flash.flipped = !state.flash.flipped;
        renderAll();
      });
    }
    const flashPrev = document.getElementById('flashPrev');
    if (flashPrev) flashPrev.addEventListener('click', () => { state.flash.index--; state.flash.flipped = false; renderAll(); });
    const flashNext = document.getElementById('flashNext');
    if (flashNext) flashNext.addEventListener('click', () => { state.flash.index++; state.flash.flipped = false; renderAll(); });
    const flashMarkOk = document.getElementById('flashMarkOk');
    if (flashMarkOk) {
      flashMarkOk.addEventListener('click', () => {
        const q = state.flash.list[state.flash.index];
        updateMastery(q.id, true);
        if (state.flash.index < state.flash.list.length - 1) state.flash.index++;
        state.flash.flipped = false;
        renderAll();
      });
    }
    const flashMarkWrong = document.getElementById('flashMarkWrong');
    if (flashMarkWrong) {
      flashMarkWrong.addEventListener('click', () => {
        const q = state.flash.list[state.flash.index];
        updateMastery(q.id, false);
        if (state.flash.index < state.flash.list.length - 1) state.flash.index++;
        state.flash.flipped = false;
        renderAll();
      });
    }

    // Bank events
    const bankWeek = document.getElementById('bankWeek');
    if (bankWeek) {
      bankWeek.addEventListener('change', (e) => {
        const v = e.target.value;
        state.bank.week = v === 'all' ? 'all' : Number(v);
        renderAll();
      });
    }
    const bankSearch = document.getElementById('bankSearch');
    if (bankSearch) {
      bankSearch.addEventListener('input', (e) => {
        const pos = e.target.selectionStart;
        state.bank.query = e.target.value;
        renderAll();
        const fresh = document.getElementById('bankSearch');
        if (fresh) { fresh.focus(); fresh.setSelectionRange(pos, pos); }
      });
    }
    const bankShowAns = document.getElementById('bankShowAns');
    if (bankShowAns) {
      bankShowAns.addEventListener('change', (e) => {
        state.bank.showAnswers = e.target.checked;
        renderAll();
      });
    }
  }

  function updateMastery(qId, isCorrect) {
    if (isCorrect) {
      store.mastered[qId] = true;
      delete store.wrong[qId];
    } else {
      store.wrong[qId] = true;
    }
    saveStore();
  }

  function handlePracticeSelect(origIdx) {
    const q = state.practice.list[state.practice.index];
    const r = state.practice.responses[q.id] || {};
    r.selectedIdx = origIdx;
    if (state.practice.instant) {
      r.revealed = true;
      r.isCorrect = origIdx === q.answer;
      updateMastery(q.id, r.isCorrect);
    }
    state.practice.responses[q.id] = r;
    renderAll();
  }

  function handlePracticeShortCheck(val) {
    const q = state.practice.list[state.practice.index];
    const r = state.practice.responses[q.id] || {};
    r.text = val;
    r.revealed = true;
    r.isCorrect = checkShortAnswer(val, q);
    state.practice.responses[q.id] = r;
    updateMastery(q.id, r.isCorrect);
    renderAll();
  }

  // Global header & keyboard events
  document.getElementById('btnHome').addEventListener('click', openHome);
  document.getElementById('btnHome').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openHome(); }
  });

  document.getElementById('subjectTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-nav]');
    if (!btn) return;
    if (btn.dataset.nav === 'home') openHome();
    else openSubject(btn.dataset.id, 'practice', 'all');
  });

  document.getElementById('btnTheme').addEventListener('click', () => {
    store.theme = store.theme === 'dark' ? 'light' : 'dark';
    saveStore();
    applyTheme();
  });

  document.getElementById('btnResetProgress').addEventListener('click', () => {
    confirmModal(
      'Đặt lại toàn bộ tiến độ?',
      'Thao tác này sẽ xóa toàn bộ danh sách câu đã thuộc, câu hay sai và lịch sử kiểm tra của cả 3 môn.',
      'Xóa tiến độ',
      true
    ).then((ok) => {
      if (!ok) return;
      store.mastered = {};
      store.wrong = {};
      store.history = { tthcm: [], lsd: [], cnxh: [] };
      saveStore();
      showToast('Đã đặt lại toàn bộ tiến độ');
      renderAll();
    });
  });

  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (state.view !== 'subject') return;

    if (state.mode === 'practice' && state.practice.list.length) {
      const p = state.practice;
      const q = p.list[p.index];
      const resp = p.responses[q.id] || {};
      const isMcq = (q.type === 'mcq') || (q.type === 'lsd' && p.lsdFormat === 'mcq');
      if (e.key === 'ArrowLeft' && p.index > 0) { p.index--; renderAll(); return; }
      if (e.key === 'ArrowRight' && p.index < p.list.length - 1) { p.index++; renderAll(); return; }
      if (isMcq && !(p.instant && resp.selectedIdx !== undefined)) {
        const map = { '1': 0, '2': 1, '3': 2, '4': 3, a: 0, b: 1, c: 2, d: 3 };
        const dispIdx = map[e.key.toLowerCase()];
        const order = resp.optionOrder || (q.options ? q.options.map((_, i) => i) : []);
        if (dispIdx !== undefined && dispIdx < order.length) {
          e.preventDefault();
          handlePracticeSelect(order[dispIdx]);
        }
      }
    } else if (state.mode === 'flashcard' && state.flash.list.length) {
      if (e.key === ' ') { e.preventDefault(); state.flash.flipped = !state.flash.flipped; renderAll(); }
      else if (e.key === 'ArrowLeft' && state.flash.index > 0) { state.flash.index--; state.flash.flipped = false; renderAll(); }
      else if (e.key === 'ArrowRight' && state.flash.index < state.flash.list.length - 1) { state.flash.index++; state.flash.flipped = false; renderAll(); }
    } else if (state.mode === 'exam' && state.exam.stage === 'running') {
      const ex = state.exam;
      if (e.key === 'ArrowLeft' && ex.index > 0) { ex.index--; renderAll(); }
      else if (e.key === 'ArrowRight' && ex.index < ex.questions.length - 1) { ex.index++; renderAll(); }
    }
  });

  renderAll();
})();
