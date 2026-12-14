(() => {
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function getLocalToday() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function parseDateStr(str) {
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function formatFullDate(str) {
    const d = parseDateStr(str);
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · ${WEEKDAYS[d.getDay()]}`;
  }

  function formatShortDate(str) {
    const d = parseDateStr(str);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }

  function getCarryoverLabel(createdDate, todayStr) {
    if (!createdDate || createdDate >= todayStr) return '';
    const d1 = parseDateStr(createdDate);
    const d2 = parseDateStr(todayStr);
    const diffDays = Math.round((d2 - d1) / (24 * 60 * 60 * 1000));
    if (diffDays === 1) return '昨日';
    if (diffDays > 1 && diffDays <= 7) return `${diffDays}天前`;
    return `${d1.getMonth() + 1}/${d1.getDate()}`;
  }

  function formatTime(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function shiftMonth(year, month, delta) {
    const d = new Date(year, month - 1 + delta, 1);
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  }

  // Detect widget mode (/widget or ?mode=widget)
  const isWidgetMode =
    window.location.pathname === '/widget' ||
    new URLSearchParams(window.location.search).get('mode') === 'widget';

  if (isWidgetMode) {
    document.documentElement.setAttribute('data-mode', 'widget');
    document.title = 'Daylog 便签';
    const inputEl = document.getElementById('todo-input');
    if (inputEl) inputEl.placeholder = '添加待办...';
  }

  // State
  const initialToday = getLocalToday();
  const [initY, initM] = initialToday.split('-').map(Number);
  const state = {
    today: initialToday,
    authEnabled: false,
    active: [],
    completedToday: [],
    viewYear: initY,
    viewMonth: initM,
    monthCounts: {},
    monthTotal: 0,
    monthActiveDays: 0,
    selectedDate: initialToday,
    selectedDayItems: [],
    editingId: null,
    mobileTab: 'today',
  };

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const authView = $('auth-view');
  const appView = $('app-view');
  const loginForm = $('login-form');
  const passwordInput = $('password-input');
  const authError = $('auth-error');
  const loginBtn = $('login-btn');
  const logoutBtn = $('logout-btn');
  const widgetOpenBtn = $('widget-open-btn');
  const fullOpenBtn = $('full-open-btn');
  const syncStatus = $('sync-status');
  const themeToggle = $('theme-toggle');
  const iconMoon = $('icon-moon');
  const iconSun = $('icon-sun');
  const metaThemeColor = $('meta-theme-color');

  const todayDateLabel = $('today-date-label');
  const todayProgress = $('today-progress');
  const addTodoForm = $('add-todo-form');
  const todoInput = $('todo-input');
  const addSubmitBtn = $('add-submit-btn');
  const activeList = $('active-list');
  const emptyActive = $('empty-active');
  const completedTodaySection = $('completed-today-section');
  const completedTodayLabel = $('completed-today-label');
  const completedTodayList = $('completed-today-list');

  const calendarMonthLabel = $('calendar-month-label');
  const monthStats = $('month-stats');
  const calendarGrid = $('calendar-grid');
  const prevMonthBtn = $('prev-month-btn');
  const nextMonthBtn = $('next-month-btn');
  const gotoTodayBtn = $('goto-today-btn');
  const selectedDayLabel = $('selected-day-label');
  const selectedDayCount = $('selected-day-count');
  const dayCompletedList = $('day-completed-list');

  const tabToday = $('tab-today');
  const tabCalendar = $('tab-calendar');
  const toastEl = $('toast');

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2200);
  }

  function setSyncLabel(text) {
    syncStatus.textContent = text;
  }

  // Theme handling
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('daylog_theme', theme);
    const isDark = theme === 'dark';
    iconMoon.classList.toggle('hidden', isDark);
    iconSun.classList.toggle('hidden', !isDark);
    metaThemeColor.setAttribute('content', isDark ? '#0C0E13' : '#F5F7FA');
  }

  function initTheme() {
    const saved = localStorage.getItem('daylog_theme');
    if (saved === 'dark' || saved === 'light') {
      applyTheme(saved);
    } else {
      applyTheme('light');
    }
  }

  // API helper
  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      credentials: 'same-origin',
      ...options,
    });
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      showAuth();
      throw new Error('Unauthorized');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || '请求失败');
    }
    return data;
  }

  function showAuth() {
    appView.classList.add('hidden');
    authView.classList.remove('hidden');
    authError.classList.add('hidden');
    passwordInput.value = '';
    setTimeout(() => passwordInput.focus(), 50);
  }

  function showApp() {
    authView.classList.add('hidden');
    appView.classList.remove('hidden');
    appView.setAttribute('data-mobile-tab', state.mobileTab);
    logoutBtn.classList.toggle('hidden', !state.authEnabled || isWidgetMode);
    if (widgetOpenBtn) widgetOpenBtn.classList.toggle('hidden', isWidgetMode);
    if (fullOpenBtn) fullOpenBtn.classList.toggle('hidden', !isWidgetMode);
  }

  // Data loading
  async function loadTodos() {
    const data = await api(`/api/todos?today=${encodeURIComponent(state.today)}`);
    state.active = data.active || [];
    state.completedToday = data.completedToday || [];
    renderTodos();
  }

  async function loadMonth() {
    const monthStr = `${state.viewYear}-${pad(state.viewMonth)}`;
    const data = await api(`/api/calendar/month?month=${encodeURIComponent(monthStr)}`);
    state.monthCounts = data.counts || {};
    state.monthTotal = data.totalCompleted || 0;
    state.monthActiveDays = data.activeDays || 0;
    renderCalendar();
  }

  async function loadSelectedDay() {
    const data = await api(`/api/calendar/day?date=${encodeURIComponent(state.selectedDate)}`);
    state.selectedDayItems = data.items || [];
    renderSelectedDay();
  }

  async function loadAll() {
    setSyncLabel('同步中...');
    try {
      if (isWidgetMode) {
        await loadTodos();
      } else {
        await Promise.all([loadTodos(), loadMonth(), loadSelectedDay()]);
      }
      setSyncLabel('已同步');
    } catch (err) {
      if (err.message !== 'Unauthorized') {
        setSyncLabel('离线');
        showToast(err.message || '加载失败');
      }
    }
  }

  // Rendering: Todos
  function createTodoRow(item, isDone) {
    const row = document.createElement('div');
    row.className = `todo-item${isDone ? ' is-done' : ''}`;

    const checkBtn = document.createElement('button');
    checkBtn.className = 'check-btn';
    checkBtn.type = 'button';
    checkBtn.setAttribute('aria-label', isDone ? '标记为未完成' : '标记为已完成');
    checkBtn.innerHTML = isDone
      ? '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>'
      : '';
    checkBtn.addEventListener('click', () => toggleTodo(item.id, !isDone));

    const body = document.createElement('div');
    body.className = 'todo-body';

    if (state.editingId === item.id) {
      const editInput = document.createElement('input');
      editInput.className = 'todo-edit-input';
      editInput.value = item.text;
      editInput.maxLength = 300;
      let committed = false;

      const commit = async () => {
        if (committed) return;
        committed = true;
        const next = editInput.value.trim();
        state.editingId = null;
        if (!next || next === item.text) {
          renderTodos();
          return;
        }
        await editTodoText(item.id, next);
      };

      editInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          committed = true;
          state.editingId = null;
          renderTodos();
        }
      });
      editInput.addEventListener('blur', commit);
      body.appendChild(editInput);
      setTimeout(() => {
        editInput.focus();
        editInput.setSelectionRange(editInput.value.length, editInput.value.length);
      }, 0);
    } else {
      const textSpan = document.createElement('span');
      textSpan.className = 'todo-text';
      textSpan.textContent = item.text;
      textSpan.title = '双击编辑';
      textSpan.addEventListener('dblclick', () => {
        state.editingId = item.id;
        renderTodos();
      });
      body.appendChild(textSpan);

      if (!isDone) {
        const badgeText = getCarryoverLabel(item.created_date, state.today);
        if (badgeText) {
          const badge = document.createElement('span');
          badge.className = 'carryover-badge';
          badge.textContent = badgeText;
          badge.title = `创建于 ${item.created_date}，已自动顺延`;
          body.appendChild(badge);
        }
      }
    }

    const delBtn = document.createElement('button');
    delBtn.className = 'delete-btn';
    delBtn.type = 'button';
    delBtn.setAttribute('aria-label', '删除');
    delBtn.title = '删除';
    delBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
    delBtn.addEventListener('click', () => removeTodo(item.id));

    row.appendChild(checkBtn);
    row.appendChild(body);
    row.appendChild(delBtn);
    return row;
  }

  function renderTodos() {
    todayDateLabel.textContent = formatFullDate(state.today);
    const totalToday = state.active.length + state.completedToday.length;
    todayProgress.textContent = `已完成 ${state.completedToday.length}/${totalToday}`;

    activeList.innerHTML = '';
    if (state.active.length === 0) {
      emptyActive.classList.remove('hidden');
    } else {
      emptyActive.classList.add('hidden');
      for (const item of state.active) {
        activeList.appendChild(createTodoRow(item, false));
      }
    }

    completedTodayList.innerHTML = '';
    if (state.completedToday.length === 0) {
      completedTodaySection.classList.add('hidden');
    } else {
      completedTodaySection.classList.remove('hidden');
      completedTodayLabel.textContent = `今日已完成 (${state.completedToday.length})`;
      for (const item of state.completedToday) {
        completedTodayList.appendChild(createTodoRow(item, true));
      }
    }
  }

  // Rendering: Calendar
  function renderCalendar() {
    calendarMonthLabel.textContent = `${state.viewYear}年 ${state.viewMonth}月`;
    monthStats.textContent =
      state.monthTotal > 0
        ? `本月完成 ${state.monthTotal} 项 · 活跃 ${state.monthActiveDays} 天`
        : '本月还没有完成记录';

    calendarGrid.innerHTML = '';
    const firstDay = new Date(state.viewYear, state.viewMonth - 1, 1);
    const startOffset = (firstDay.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(state.viewYear, state.viewMonth, 0).getDate();

    for (let i = 0; i < startOffset; i++) {
      const spacer = document.createElement('div');
      calendarGrid.appendChild(spacer);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${state.viewYear}-${pad(state.viewMonth)}-${pad(day)}`;
      const count = state.monthCounts[dateStr] || 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cal-cell';
      if (dateStr === state.today) btn.classList.add('is-today');
      if (dateStr === state.selectedDate) btn.classList.add('is-selected');
      if (count > 0) btn.classList.add('has-done');
      if (count > 0) btn.title = `${dateStr} 完成 ${count} 项`;

      const num = document.createElement('span');
      num.textContent = String(day);
      const dot = document.createElement('span');
      dot.className = 'cal-dot';

      btn.appendChild(num);
      btn.appendChild(dot);
      btn.addEventListener('click', async () => {
        state.selectedDate = dateStr;
        renderCalendar();
        await loadSelectedDay();
      });

      calendarGrid.appendChild(btn);
    }
  }

  function renderSelectedDay() {
    const isToday = state.selectedDate === state.today;
    selectedDayLabel.textContent = `${formatShortDate(state.selectedDate)}${isToday ? '（今天）' : ''} 完成记录`;
    selectedDayCount.textContent = `${state.selectedDayItems.length} 项`;

    dayCompletedList.innerHTML = '';
    if (state.selectedDayItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'day-empty';
      empty.textContent = '这一天没有完成记录';
      dayCompletedList.appendChild(empty);
      return;
    }

    for (const item of state.selectedDayItems) {
      const el = document.createElement('div');
      el.className = 'day-completed-item';

      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'day-check-badge';
      badge.title = '取消完成';
      badge.innerHTML = '✓';
      badge.addEventListener('click', () => toggleTodo(item.id, false));

      const text = document.createElement('span');
      text.className = 'day-item-text';
      text.textContent = item.text;

      const time = document.createElement('span');
      time.className = 'day-item-time';
      time.textContent = formatTime(item.completed_at);

      el.appendChild(badge);
      el.appendChild(text);
      el.appendChild(time);
      dayCompletedList.appendChild(el);
    }
  }

  // Actions
  async function addTodo(text) {
    setSyncLabel('保存中...');
    try {
      const { todo } = await api('/api/todos', {
        method: 'POST',
        body: JSON.stringify({ text, today: state.today }),
      });
      state.active.unshift(todo);
      renderTodos();
      setSyncLabel('已同步');
    } catch (err) {
      setSyncLabel('同步失败');
      showToast(err.message || '添加失败');
    }
  }

  async function toggleTodo(id, completed) {
    setSyncLabel('保存中...');
    try {
      await api(`/api/todos/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ completed, today: state.today }),
      });
      if (isWidgetMode) {
        await loadTodos();
      } else {
        await Promise.all([loadTodos(), loadMonth(), loadSelectedDay()]);
      }
      setSyncLabel('已同步');
    } catch (err) {
      setSyncLabel('同步失败');
      showToast(err.message || '更新失败');
    }
  }

  async function editTodoText(id, text) {
    setSyncLabel('保存中...');
    try {
      await api(`/api/todos/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ text }),
      });
      if (isWidgetMode) {
        await loadTodos();
      } else {
        await Promise.all([loadTodos(), loadSelectedDay()]);
      }
      setSyncLabel('已同步');
    } catch (err) {
      setSyncLabel('同步失败');
      showToast(err.message || '保存失败');
    }
  }

  async function removeTodo(id) {
    setSyncLabel('删除中...');
    try {
      await api(`/api/todos/${id}`, { method: 'DELETE' });
      if (isWidgetMode) {
        await loadTodos();
      } else {
        await Promise.all([loadTodos(), loadMonth(), loadSelectedDay()]);
      }
      setSyncLabel('已同步');
    } catch (err) {
      setSyncLabel('同步失败');
      showToast(err.message || '删除失败');
    }
  }

  // Events
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = passwordInput.value;
    if (!password) return;
    loginBtn.disabled = true;
    authError.classList.add('hidden');
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      showApp();
      await loadAll();
    } catch (err) {
      authError.textContent = err.message || '登录失败';
      authError.classList.remove('hidden');
      passwordInput.select();
    } finally {
      loginBtn.disabled = false;
    }
  });

  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    showAuth();
  });

  themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });

  if (widgetOpenBtn) {
    widgetOpenBtn.addEventListener('click', async () => {
      const w = 220;
      const h = 220;
      // Prefer Document Picture-in-Picture (always-on-top) when available (HTTPS / localhost)
      if ('documentPictureInPicture' in window) {
        try {
          const pipWin = await window.documentPictureInPicture.requestWindow({
            width: w,
            height: h,
          });
          pipWin.document.body.style.margin = '0';
          pipWin.document.body.style.overflow = 'hidden';
          const iframe = pipWin.document.createElement('iframe');
          iframe.src = '/widget';
          iframe.style.width = '100vw';
          iframe.style.height = '100vh';
          iframe.style.border = 'none';
          pipWin.document.body.appendChild(iframe);
          return;
        } catch {
          // Fall back to standard popup window
        }
      }
      const left = Math.max(0, (window.screen.availWidth || 1280) - w - 16);
      const top = 20;
      window.open(
        '/widget',
        'daylog_widget',
        `popup=yes,width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`
      );
    });
  }

  if (fullOpenBtn) {
    fullOpenBtn.addEventListener('click', () => {
      window.open('/', '_blank');
    });
  }

  todoInput.addEventListener('input', () => {
    addSubmitBtn.classList.toggle('hidden', !todoInput.value.trim());
  });

  addTodoForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = todoInput.value.trim();
    if (!text) return;
    todoInput.value = '';
    addSubmitBtn.classList.add('hidden');
    await addTodo(text);
    todoInput.focus();
  });

  prevMonthBtn.addEventListener('click', async () => {
    const next = shiftMonth(state.viewYear, state.viewMonth, -1);
    state.viewYear = next.year;
    state.viewMonth = next.month;
    await loadMonth();
  });

  nextMonthBtn.addEventListener('click', async () => {
    const next = shiftMonth(state.viewYear, state.viewMonth, 1);
    state.viewYear = next.year;
    state.viewMonth = next.month;
    await loadMonth();
  });

  gotoTodayBtn.addEventListener('click', async () => {
    state.today = getLocalToday();
    const [y, m] = state.today.split('-').map(Number);
    state.viewYear = y;
    state.viewMonth = m;
    state.selectedDate = state.today;
    await loadAll();
  });

  function switchMobileTab(tab) {
    state.mobileTab = tab;
    appView.setAttribute('data-mobile-tab', tab);
    tabToday.classList.toggle('active', tab === 'today');
    tabCalendar.classList.toggle('active', tab === 'calendar');
  }

  tabToday.addEventListener('click', () => switchMobileTab('today'));
  tabCalendar.addEventListener('click', () => switchMobileTab('calendar'));

  // Keyboard shortcut: press '/' to focus quick-add input
  document.addEventListener('keydown', (e) => {
    if (
      e.key === '/' &&
      !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName) &&
      !appView.classList.contains('hidden')
    ) {
      e.preventDefault();
      todoInput.focus();
    }
  });

  // Detect day rollover & refresh when returning to tab/widget
  function handleRefreshOnFocus() {
    if (appView.classList.contains('hidden')) return;
    const nowToday = getLocalToday();
    if (nowToday !== state.today) {
      state.today = nowToday;
      const [y, m] = nowToday.split('-').map(Number);
      state.viewYear = y;
      state.viewMonth = m;
      state.selectedDate = nowToday;
    }
    loadAll();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') handleRefreshOnFocus();
  });

  if (isWidgetMode) {
    window.addEventListener('focus', handleRefreshOnFocus);
    setInterval(() => {
      if (document.visibilityState === 'visible' && !appView.classList.contains('hidden')) {
        loadTodos().catch(() => {});
      }
    }, 30000);
  }

  // Register PWA Service Worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  // Boot
  async function boot() {
    initTheme();
    try {
      const me = await api('/api/auth/me');
      state.authEnabled = Boolean(me.authEnabled);
      if (me.authenticated) {
        showApp();
        await loadAll();
      } else {
        showAuth();
      }
    } catch {
      showAuth();
    }
  }

  boot();
})();
