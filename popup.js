const keywordInput = document.getElementById("keywordInput");
const searchButton = document.getElementById("searchButton");
const clearButton = document.getElementById("clearButton");
const resultsList = document.getElementById("resultsList");
const resultCount = document.getElementById("resultCount");
const emptyState = document.getElementById("emptyState");
const resultsPanel = document.getElementById("resultsPanel");
const progress = document.getElementById("progress");
const progressText = document.getElementById("progressText");
const progressBar = document.getElementById("progressBar");
const detailPanel = document.getElementById("detailPanel");
const detailTitle = document.getElementById("detailTitle");
const detailMeta = document.getElementById("detailMeta");
const detailBody = document.getElementById("detailBody");
const backButton = document.getElementById("backButton");
const statusPill = document.getElementById("statusPill");

const API_BASE = "https://www.nodeseek.com/api/notification/message";
const CONCURRENCY_LIMIT = 4;
const REQUEST_TIMEOUT_MS = 8000;
const RETRY_LIMIT = 2;
const RETRY_DELAY_MS = 600;

const state = {
  results: [],
  keyword: "",
  threads: new Map()
};

function setStatus(text, isReady = false) {
  statusPill.textContent = text;
  statusPill.style.background = isReady
    ? "rgba(54, 149, 93, 0.28)"
    : "rgba(210, 91, 46, 0.28)";
  statusPill.style.color = "#fff4ec";
}

function setLoading(isLoading) {
  searchButton.disabled = isLoading;
  searchButton.textContent = isLoading ? "搜索中..." : "确定搜索";
}

function setProgress(total, done) {
  const safeTotal = Math.max(0, total);
  const safeDone = Math.min(Math.max(0, done), safeTotal);
  const percent = safeTotal === 0 ? 0 : Math.round((safeDone / safeTotal) * 100);
  progressText.textContent = `${safeDone}/${safeTotal}`;
  progressBar.style.width = `${percent}%`;
  progress.style.display = safeTotal > 0 ? "grid" : "none";
}

function hideProgress() {
  progress.style.display = "none";
  progressText.textContent = "0/0";
  progressBar.style.width = "0%";
}

function buildSnippet(text, keyword, span = 5) {
  const lowerText = text.toLowerCase();
  const lowerKeyword = keyword.toLowerCase();
  const index = lowerText.indexOf(lowerKeyword);
  if (index === -1) return null;

  const start = Math.max(0, index - span);
  const end = Math.min(text.length, index + keyword.length + span);
  const prefix = text.slice(start, index);
  const match = text.slice(index, index + keyword.length);
  const suffix = text.slice(index + keyword.length, end);

  const prefixEllipsis = start > 0 ? "..." : "";
  const suffixEllipsis = end < text.length ? "..." : "";

  return {
    html: `${prefixEllipsis}${escapeHtml(prefix)}<mark>${escapeHtml(
      match
    )}</mark>${escapeHtml(suffix)}${suffixEllipsis}`,
    raw: `${prefixEllipsis}${prefix}${match}${suffix}${suffixEllipsis}`
  };
}

function highlightKeyword(text, keyword) {
  if (!keyword) return escapeHtml(text);
  const source = String(text ?? "");
  const lowerText = source.toLowerCase();
  const lowerKeyword = keyword.toLowerCase();
  if (!lowerKeyword) return escapeHtml(source);

  let result = "";
  let index = 0;
  let matchIndex = lowerText.indexOf(lowerKeyword, index);

  while (matchIndex !== -1) {
    result += escapeHtml(source.slice(index, matchIndex));
    result += `<mark>${escapeHtml(
      source.slice(matchIndex, matchIndex + lowerKeyword.length)
    )}</mark>`;
    index = matchIndex + lowerKeyword.length;
    matchIndex = lowerText.indexOf(lowerKeyword, index);
  }

  result += escapeHtml(source.slice(index));
  return result;
}

function escapeHtml(value) {
  const text = String(value ?? "");
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (num) => String(num).padStart(2, "0");
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hour = pad(date.getHours());
  const minute = pad(date.getMinutes());
  const second = pad(date.getSeconds());
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

function computeScore(text, keyword) {
  const lowerText = text.toLowerCase();
  const lowerKeyword = keyword.toLowerCase();
  const firstIndex = lowerText.indexOf(lowerKeyword);
  if (firstIndex === -1) return -Infinity;

  let count = 0;
  let index = 0;
  while ((index = lowerText.indexOf(lowerKeyword, index)) !== -1) {
    count += 1;
    index += lowerKeyword.length;
  }

  return count * 100 - firstIndex;
}

async function fetchJson(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const response = await fetch(url, {
    method: "GET",
    credentials: "include",
    headers: {
      Accept: "application/json"
    },
    signal: controller.signal
  });
  clearTimeout(timeoutId);

  if (!response.ok) {
    throw new Error(`请求失败: ${response.status}`);
  }

  return response.json();
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(url) {
  let attempt = 0;
  while (true) {
    try {
      return await fetchJson(url);
    } catch (error) {
      if (attempt >= RETRY_LIMIT) {
        throw error;
      }
      attempt += 1;
      await wait(RETRY_DELAY_MS * attempt);
    }
  }
}

async function fetchMessageList() {
  return fetchJsonWithRetry(`${API_BASE}/list`);
}

async function fetchThreadMessages(receiverId) {
  return fetchJsonWithRetry(`${API_BASE}/with/${receiverId}`);
}

async function loadThreads(receiverIds) {
  const threads = new Map();
  const limit = Math.max(1, CONCURRENCY_LIMIT);
  let cursor = 0;
  let completed = 0;

  setProgress(receiverIds.length, 0);

  const workers = Array.from(
    { length: Math.min(limit, receiverIds.length) },
    async () => {
      while (cursor < receiverIds.length) {
        const currentIndex = cursor;
        cursor += 1;
        const receiverId = receiverIds[currentIndex];
        try {
          const data = await fetchThreadMessages(receiverId);
          if (!data?.success) continue;
          threads.set(receiverId, data);
        } catch (error) {
          console.error("会话拉取失败", receiverId, error);
        } finally {
          completed += 1;
          setProgress(receiverIds.length, completed);
        }
      }
    }
  );

  await Promise.all(workers);

  return threads;
}

function renderResults() {
  resultsList.innerHTML = "";

  if (!state.keyword) {
    resultCount.textContent = "请输入关键词开始搜索";
    emptyState.style.display = "block";
    return;
  }

  if (state.results.length === 0) {
    resultCount.textContent = "没有找到匹配内容";
    emptyState.style.display = "block";
    return;
  }

  resultCount.textContent = `共找到 ${state.results.length} 条匹配`;
  emptyState.style.display = "none";

  state.results.forEach((item) => {
    const card = document.createElement("div");
    card.className = "result-card";
    card.dataset.messageId = item.id;

    card.innerHTML = `
      <div class="result-title">
        <span>${item.user} · 私信</span>
        <span>${item.time}</span>
      </div>
      <div class="result-snippet">${item.snippetHtml}</div>
    `;

    card.addEventListener("click", () => showDetail(item));
    resultsList.appendChild(card);
  });
}

function renderDetailMessages(thread, keyword) {
  if (!thread) {
    detailBody.textContent = "暂无详情";
    return;
  }

  const { msgArray = [], talkTo } = thread;
  if (msgArray.length === 0) {
    detailBody.textContent = "暂无消息";
    return;
  }

  const sorted = [...msgArray].sort(
    (a, b) => new Date(a.created_at) - new Date(b.created_at)
  );

  detailBody.innerHTML = sorted
    .map((message) => {
      const fromTalkTo = talkTo && message.sender_id === talkTo.member_id;
      const name = fromTalkTo ? talkTo.member_name : "我";
      const time = formatDateTime(message.created_at);
      return `
        <div class="detail-message ${fromTalkTo ? "from-them" : "from-me"}">
          <div class="detail-message-meta">${escapeHtml(
            name
          )} · ${escapeHtml(time)}</div>
          <div class="detail-message-text">${highlightKeyword(
            message.content,
            keyword
          )}</div>
        </div>
      `;
    })
    .join("");
}

function showDetail(item) {
  detailTitle.textContent = item.threadTitle;
  detailMeta.textContent = `共 ${item.threadSize} 条消息`;
  renderDetailMessages(item.threadData, state.keyword);

  detailPanel.setAttribute("aria-hidden", "false");
  resultsPanel.style.display = "none";
}

function hideDetail() {
  detailPanel.setAttribute("aria-hidden", "true");
  resultsPanel.style.display = "grid";
}

function normalizeReceiverIds(msgArray) {
  const ids = msgArray
    .map((item) => Number(item.receiver_id))
    .filter((value) => Number.isFinite(value));
  return Array.from(new Set(ids));
}

async function performSearch() {
  const keyword = keywordInput.value.trim();
  state.keyword = keyword;

  if (!keyword) {
    state.results = [];
    renderResults();
    return;
  }

  setLoading(true);
  setStatus("正在拉取私信...", false);
  hideProgress();

  try {
    const listData = await fetchMessageList();
    if (!listData?.success) {
      throw new Error("消息列表返回异常");
    }

    const receiverIds = normalizeReceiverIds(listData.msgArray || []);
    const threads = await loadThreads(receiverIds);
    state.threads = threads;

    const results = [];

    for (const [receiverId, thread] of threads.entries()) {
      const { msgArray = [], talkTo } = thread;
      const threadTitle = talkTo?.member_name || `会话 ${receiverId}`;

      for (const message of msgArray) {
        const snippet = buildSnippet(message.content || "", keyword, 5);
        if (!snippet) continue;

        const score = computeScore(message.content || "", keyword);
        results.push({
          id: `${receiverId}-${message.id}`,
          threadId: receiverId,
          threadTitle,
          user: threadTitle,
          time: formatDateTime(message.created_at),
          rawTime: message.created_at,
          text: message.content,
          snippetHtml: snippet.html,
          snippetRaw: snippet.raw,
          score,
          threadData: thread,
          threadSize: msgArray.length
        });
      }
    }

    results.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return new Date(b.rawTime) - new Date(a.rawTime);
    });

    state.results = results;
    setStatus(`已加载 ${receiverIds.length} 个对话`, true);
    renderResults();
  } catch (error) {
    console.error(error);
    setStatus("拉取失败", false);
    resultCount.textContent = "加载失败，请确认已登录 NodeSeek";
    emptyState.style.display = "block";
  } finally {
    setLoading(false);
    if (!state.keyword) hideProgress();
  }
}

searchButton.addEventListener("click", performSearch);
clearButton.addEventListener("click", () => {
  keywordInput.value = "";
  state.keyword = "";
  state.results = [];
  hideDetail();
  renderResults();
});

keywordInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    performSearch();
  }
});

backButton.addEventListener("click", hideDetail);

setStatus("等待搜索", false);
renderResults();
