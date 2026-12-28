import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.min.mjs";
import { getStroke } from "https://cdn.jsdelivr.net/npm/perfect-freehand@1.2.2/dist/esm/index.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.worker.min.mjs";

const DB_NAME = "nexora-notes";
const DB_VERSION = 1;
const A4 = { width: 595.28, height: 841.89 };
const state = {
  db: null,
  documents: [],
  document: null,
  pdf: null,
  tool: "pen",
  color: "#243b35",
  size: 4,
  fingerDraw: false,
  eraseMode: "stroke",
  activePageId: null,
  selection: new Set(),
  selectionBounds: null,
  gesture: null,
  pageObserver: null,
  visibleObserver: null,
  thumbnailObserver: null,
  saveTimer: 0,
  saveQueue: Promise.resolve(),
  toastTimer: 0,
  libraryFilter: "",
  laserTimer: 0,
  laserTrack: null,
  drag: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const elements = {
  library: $("#libraryView"),
  reader: $("#readerView"),
  libraryGrid: $("#libraryGrid"),
  emptyLibrary: $("#emptyLibrary"),
  search: $("#librarySearch"),
  fileInput: $("#pdfFileInput"),
  title: $("#documentTitle"),
  saveState: $("#saveState"),
  pagesViewport: $("#pagesViewport"),
  pages: $("#pagesContainer"),
  thumbnails: $("#thumbnailList"),
  rail: $("#thumbnailRail"),
  toolbar: $("#floatingToolbar"),
  pageCounter: $("#pageCounter"),
  fingerButton: $("#fingerDrawButton"),
  eraserMode: $("#eraserModeButton"),
  selectionActions: $("#selectionActions"),
  selectionColor: $("#selectionColorButton"),
  selectionScale: $("#selectionScaleButton"),
  deleteSelection: $("#deleteSelectionButton"),
  toast: $("#toast"),
  pageDialog: $("#pageDialog"),
  confirmDialog: $("#confirmDialog"),
  confirmTitle: $("#confirmTitle"),
  confirmMessage: $("#confirmMessage"),
  confirmAction: $("#confirmAction"),
  connection: $("#connectionStatus"),
};

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("documents")) {
        const store = database.createObjectStore("documents", { keyPath: "id", autoIncrement: true });
        store.createIndex("updatedAt", "updatedAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("تعذر فتح قاعدة البيانات المحلية."));
  });
}

function storeRequest(mode, operation) {
  return new Promise((resolve, reject) => {
    const transaction = state.db.transaction("documents", mode);
    const request = operation(transaction.objectStore("documents"));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("تعذر الوصول إلى المكتبة المحلية."));
    transaction.onabort = () => reject(transaction.error || new Error("أُلغيت عملية التخزين."));
  });
}

function getAllDocuments() {
  return storeRequest("readonly", store => store.getAll());
}

function saveDocumentRecord(documentRecord) {
  return storeRequest("readwrite", store => store.put(documentRecord));
}

function deleteDocumentRecord(id) {
  return storeRequest("readwrite", store => store.delete(id));
}

function makeId() {
  return self.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function formatDate(value) {
  return new Intl.DateTimeFormat("ar", { day: "numeric", month: "short", year: "numeric" }).format(new Date(value));
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => elements.toast.classList.remove("show"), 2600);
}

function setSaveStatus(status) {
  elements.saveState.textContent = status === "saving" ? "جارٍ الحفظ…" : status === "error" ? "تعذّر الحفظ" : "محفوظ";
  elements.saveState.classList.toggle("saving", status === "saving");
}

function safeErrorMessage(error) {
  return error instanceof Error ? error.message : "حدث خطأ غير متوقع.";
}

function setLibraryVisible() {
  elements.reader.hidden = true;
  elements.library.hidden = false;
  state.document = null;
  state.pdf = null;
  state.activePageId = null;
  state.selection.clear();
  renderLibrary();
}

function renderLibrary() {
  const query = state.libraryFilter.trim().toLocaleLowerCase();
  const documents = state.documents.filter(documentRecord => documentRecord.title.toLocaleLowerCase().includes(query));
  elements.libraryGrid.innerHTML = documents.map((documentRecord, index) => {
    const count = documentRecord.pages.length;
    return `<article class="document-card" data-document-id="${documentRecord.id}" style="animation-delay:${Math.min(index * 45, 360)}ms">
      <div class="document-cover"><span class="cover-glyph" aria-hidden="true">✧</span><span class="cover-page-count">${count} صفحة</span></div>
      <div class="card-meta"><div class="card-meta-main"><h3 title="${escapeHtml(documentRecord.title)}">${escapeHtml(documentRecord.title)}</h3>
      <p>آخر تعديل ${formatDate(documentRecord.updatedAt || documentRecord.createdAt)}</p></div>
      <button class="card-menu" type="button" data-delete-doc="${documentRecord.id}" aria-label="حذف ${escapeHtml(documentRecord.title)}" title="حذف">⋯</button></div>
    </article>`;
  }).join("");
  elements.emptyLibrary.hidden = documents.length > 0;
  elements.libraryGrid.hidden = documents.length === 0;
  if (!documents.length && state.documents.length) {
    $("h3", elements.emptyLibrary).textContent = "لا توجد نتائج";
    $("p", elements.emptyLibrary).textContent = "جرّب كلمة أخرى أو امسح البحث لعرض مكتبتك.";
    $("#emptyImportButton", elements.emptyLibrary).hidden = true;
  } else {
    $("h3", elements.emptyLibrary).textContent = "ابدأ بملفك الأول";
    $("p", elements.emptyLibrary).textContent = "اسحب ملف PDF إلى هنا، أو اختره من جهازك. سيبقى محفوظاً في هذه المكتبة.";
    $("#emptyImportButton", elements.emptyLibrary).hidden = false;
  }
}

async function reloadLibrary() {
  const records = await getAllDocuments();
  state.documents = records.sort((first, second) => (second.updatedAt || 0) - (first.updatedAt || 0));
  renderLibrary();
}

async function importPdf(file) {
  if (!file || (!file.type.includes("pdf") && !file.name.toLowerCase().endsWith(".pdf"))) {
    showToast("اختر ملف PDF صالحاً.");
    return;
  }
  try {
    const bytes = await file.arrayBuffer();
    const loadedPdf = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
    const pages = Array.from({ length: loadedPdf.numPages }, (_, index) => ({
      id: makeId(), kind: "pdf", sourceIndex: index, strokes: [], history: { past: [], future: [] }, bookmarked: false,
    }));
    const record = {
      title: file.name.replace(/\.pdf$/i, ""),
      blob: file,
      pageCount: loadedPdf.numPages,
      pages,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await loadedPdf.destroy();
    const id = await storeRequest("readwrite", store => store.add(record));
    record.id = id;
    state.documents.unshift(record);
    renderLibrary();
    await openDocument(record.id);
  } catch (error) {
    showToast(`لم نتمكن من استيراد الملف: ${safeErrorMessage(error)}`);
  } finally {
    elements.fileInput.value = "";
  }
}

async function askConfirm(title, message, actionLabel = "حذف") {
  elements.confirmTitle.textContent = title;
  elements.confirmMessage.textContent = message;
  elements.confirmAction.textContent = actionLabel;
  elements.confirmDialog.showModal();
  return new Promise(resolve => {
    elements.confirmDialog.addEventListener("close", () => {
      resolve(elements.confirmDialog.returnValue === "confirm");
    }, { once: true });
  });
}

async function removeDocument(id) {
  const record = state.documents.find(documentRecord => documentRecord.id === id);
  if (!record) return;
  const confirmed = await askConfirm("حذف المستند؟", `سيُحذف «${record.title}» وصفحاته المحفوظة من هذا الجهاز.`, "حذف المستند");
  if (!confirmed) return;
  try {
    await deleteDocumentRecord(id);
    state.documents = state.documents.filter(documentRecord => documentRecord.id !== id);
    renderLibrary();
    showToast("حُذف المستند من هذا الجهاز.");
  } catch (error) {
    showToast(`تعذر الحذف: ${safeErrorMessage(error)}`);
  }
}

async function openDocument(id) {
  try {
    const record = await storeRequest("readonly", store => store.get(id));
    if (!record) throw new Error("لم نعثر على هذا المستند في المكتبة.");
    if (state.pdf) await state.pdf.destroy();
    state.pdf = null;
    state.document = record;
    state.pdf = await pdfjsLib.getDocument({ data: await record.blob.arrayBuffer() }).promise;
    state.activePageId = record.pages[0]?.id || null;
    state.selection.clear();
    elements.title.textContent = record.title;
    elements.library.hidden = true;
    elements.reader.hidden = false;
    elements.pagesViewport.scrollTop = 0;
    elements.reader.classList.toggle("finger-draw", state.fingerDraw);
    renderPages();
    renderThumbnails();
    setSaveStatus("saved");
    $("#readerHint").classList.remove("dismissed");
  } catch (error) {
    showToast(`تعذّر فتح المستند: ${safeErrorMessage(error)}`);
  }
}

function makePageShell(page, index) {
  const shell = document.createElement("section");
  shell.className = "page-shell";
  shell.dataset.pageId = page.id;
  shell.dataset.pageIndex = String(index);
  if (page.kind === "pdf") {
    shell.innerHTML = '<canvas class="page-pdf-canvas" aria-label="صفحة من ملف PDF"></canvas><canvas class="ink-layer" aria-label="طبقة الكتابة"></canvas>';
    shell.style.aspectRatio = "0.707 / 1";
  } else {
    shell.innerHTML = `<div class="blank-page ${page.style === "lined" ? "lined" : page.style === "grid" ? "grid" : ""}"></div><canvas class="ink-layer" aria-label="طبقة الكتابة"></canvas>`;
    shell.style.aspectRatio = "0.707 / 1";
  }
  $(".ink-layer", shell).dataset.pageId = page.id;
  return shell;
}

function renderPages() {
  if (!state.document) return;
  state.pageObserver?.disconnect();
  state.visibleObserver?.disconnect();
  elements.pages.replaceChildren();
  for (const [index, page] of state.document.pages.entries()) {
    const shell = makePageShell(page, index);
    elements.pages.append(shell);
  }
  state.pageObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const shell = entry.target;
      state.pageObserver.unobserve(shell);
      renderPage(shell).catch(error => showToast(`تعذر عرض الصفحة: ${safeErrorMessage(error)}`));
    }
  }, { root: elements.pagesViewport, rootMargin: "850px 0px" });
  state.visibleObserver = new IntersectionObserver(entries => {
    const visible = entries.filter(entry => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
    if (visible) setActivePage(visible.target.dataset.pageId, Number(visible.target.dataset.pageIndex));
  }, { root: elements.pagesViewport, threshold: [0.2, 0.5, 0.8] });
  for (const shell of $$(".page-shell", elements.pages)) {
    state.pageObserver.observe(shell);
    state.visibleObserver.observe(shell);
  }
  updatePageCounter(0);
}

async function renderPage(shell) {
  if (!state.document || !shell.isConnected) return;
  const page = state.document.pages.find(item => item.id === shell.dataset.pageId);
  if (!page) return;
  const pdfCanvas = $(".page-pdf-canvas", shell);
  if (page.kind === "pdf" && pdfCanvas && !pdfCanvas.dataset.rendered && !pdfCanvas.dataset.rendering) {
    pdfCanvas.dataset.rendering = "true";
    try {
      const pdfPage = await state.pdf.getPage(page.sourceIndex + 1);
      const stageWidth = Math.max(220, elements.pagesViewport.clientWidth - 54);
      const baseViewport = pdfPage.getViewport({ scale: 1 });
      const scale = Math.min(stageWidth / baseViewport.width, 1.45);
      const viewport = pdfPage.getViewport({ scale });
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2.5);
      const displayViewport = pdfPage.getViewport({ scale: scale * pixelRatio });
      const context = pdfCanvas.getContext("2d", { alpha: false });
      pdfCanvas.width = Math.ceil(displayViewport.width);
      pdfCanvas.height = Math.ceil(displayViewport.height);
      pdfCanvas.style.width = "100%";
      shell.style.width = `min(${viewport.width}px, 100%)`;
      shell.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
      await pdfPage.render({ canvasContext: context, viewport: displayViewport, background: "#ffffff" }).promise;
      pdfCanvas.dataset.rendered = "true";
      const ink = $(".ink-layer", shell);
      ink.width = pdfCanvas.width;
      ink.height = pdfCanvas.height;
    } finally {
      pdfCanvas.dataset.rendering = "";
    }
  } else if (page.kind === "blank") {
    const width = Math.max(220, Math.min(794, elements.pagesViewport.clientWidth - 54));
    shell.style.width = `min(${width}px, 100%)`;
    shell.style.aspectRatio = `${A4.width} / ${A4.height}`;
    const ink = $(".ink-layer", shell);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2.5);
    ink.width = Math.ceil(width * pixelRatio);
    ink.height = Math.ceil(width * (A4.height / A4.width) * pixelRatio);
  }
  drawPage(page, shell);
  await renderThumbnail(page, shell.dataset.pageIndex);
}

function setActivePage(id, index) {
  if (!id || !state.document) return;
  state.activePageId = id;
  for (const shell of $$(".page-shell", elements.pages)) shell.classList.toggle("active-page", shell.dataset.pageId === id);
  for (const card of $$(".thumbnail-card", elements.thumbnails)) card.classList.toggle("active", card.dataset.pageId === id);
  updatePageCounter(index);
  updateHistoryButtons();
}

function updatePageCounter(index) {
  if (!state.document) return;
  elements.pageCounter.textContent = `${index + 1} / ${state.document.pages.length}`;
}

function renderThumbnails() {
  state.thumbnailObserver?.disconnect();
  elements.thumbnails.replaceChildren();
  for (const [index, page] of state.document.pages.entries()) {
    const card = document.createElement("div");
    card.className = `thumbnail-card${page.id === state.activePageId ? " active" : ""}`;
    card.dataset.pageId = page.id;
    card.dataset.pageIndex = String(index);
    card.tabIndex = 0;
    card.innerHTML = `<div class="thumbnail-actions"><button class="bookmark-page${page.bookmarked ? " bookmarked" : ""}" type="button" aria-label="${page.bookmarked ? "إزالة العلامة المرجعية" : "إضافة علامة مرجعية"}" title="علامة مرجعية">★</button><button class="remove-page" type="button" aria-label="حذف الصفحة" title="حذف الصفحة">×</button></div><canvas class="thumbnail-canvas" aria-label="مصغّر الصفحة"></canvas><span class="thumbnail-label">${page.kind === "pdf" ? `صفحة ${page.sourceIndex + 1}` : `ورقة ${index + 1}`}</span>`;
    elements.thumbnails.append(card);
  }
  state.thumbnailObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const card = entry.target;
      state.thumbnailObserver.unobserve(card);
      const page = state.document.pages.find(item => item.id === card.dataset.pageId);
      if (page) renderThumbnail(page, card.dataset.pageIndex).catch(error => showToast(`تعذر عرض المصغّر: ${safeErrorMessage(error)}`));
    }
  }, { root: elements.rail, rootMargin: "200px" });
  for (const card of $$(".thumbnail-card", elements.thumbnails)) state.thumbnailObserver.observe(card);
}

async function renderThumbnail(page, index) {
  const card = $(`.thumbnail-card[data-page-id="${page.id}"]`, elements.thumbnails);
  const canvas = card && $(".thumbnail-canvas", card);
  if (!canvas || canvas.dataset.rendered || canvas.dataset.rendering || !state.pdf) return;
  canvas.dataset.rendering = "true";
  try {
    const context = canvas.getContext("2d", { alpha: false });
    const width = 126;
    const height = Math.round(width * A4.height / A4.width);
    canvas.width = width;
    canvas.height = height;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    if (page.kind === "pdf") {
      const pdfPage = await state.pdf.getPage(page.sourceIndex + 1);
      const viewport = pdfPage.getViewport({ scale: width / pdfPage.getViewport({ scale: 1 }).width });
      await pdfPage.render({ canvasContext: context, viewport }).promise;
    } else if (page.style === "lined") {
      context.strokeStyle = "#e4ebe5";
      for (let y = 16; y < height; y += 14) { context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke(); }
    } else if (page.style === "grid") {
      context.strokeStyle = "#e4ebe5";
      for (let x = 0; x < width; x += 12) { context.beginPath(); context.moveTo(x, 0); context.lineTo(x, height); context.stroke(); }
      for (let y = 0; y < height; y += 12) { context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke(); }
    }
    paintStrokes(context, page.strokes || [], width, height, 1, false);
    canvas.dataset.rendered = "true";
    card.dataset.pageIndex = String(index);
  } finally {
    canvas.dataset.rendering = "";
  }
}

function paintStrokes(context, strokes, width, height, pixelRatio = 1, selection = null) {
  for (const stroke of strokes) {
    if (!stroke.points?.length) continue;
    const points = stroke.points.map(point => [point.x * width, point.y * height, point.p ?? 0.5]);
    const isHighlighter = stroke.tool === "highlighter";
    const outline = getStroke(points, {
      size: stroke.size * (isHighlighter ? 2 : 1),
      thinning: isHighlighter ? 0.04 : 0.68,
      smoothing: 0.72,
      streamline: 0.48,
      simulatePressure: false,
      last: true,
    });
    if (!outline.length) continue;
    context.save();
    context.scale(pixelRatio, pixelRatio);
    context.globalCompositeOperation = isHighlighter ? "multiply" : "source-over";
    context.globalAlpha = isHighlighter ? 0.3 : 1;
    context.fillStyle = stroke.color;
    context.beginPath();
    context.moveTo(outline[0][0], outline[0][1]);
    for (let index = 1; index < outline.length; index += 1) context.lineTo(outline[index][0], outline[index][1]);
    context.closePath();
    context.fill();
    context.restore();
  }
  if (selection) {
    const selectedStrokes = selection instanceof Set
      ? strokes.filter(stroke => selection.has(stroke.id))
      : strokes.filter(stroke => stroke.selected);
    if (selectedStrokes.length) {
      const points = selectedStrokes.flatMap(stroke => stroke.points || []);
      if (points.length) {
        const minX = Math.min(...points.map(point => point.x)) * width;
        const maxX = Math.max(...points.map(point => point.x)) * width;
        const minY = Math.min(...points.map(point => point.y)) * height;
        const maxY = Math.max(...points.map(point => point.y)) * height;
        context.save();
        context.setLineDash([5, 4]);
        context.strokeStyle = "#1c6258";
        context.lineWidth = 1.2;
        context.strokeRect(minX - 7, minY - 7, maxX - minX + 14, maxY - minY + 14);
        context.restore();
      }
    }
  }
}

function currentPage() {
  return state.document?.pages.find(page => page.id === state.activePageId) || null;
}

function drawPage(page, shell) {
  const canvas = $(".ink-layer", shell);
  if (!canvas || !canvas.width || !canvas.height) return;
  const context = canvas.getContext("2d");
  const ratio = canvas.width / Math.max(1, canvas.clientWidth);
  context.clearRect(0, 0, canvas.width, canvas.height);
  paintStrokes(context, page.strokes || [], canvas.clientWidth, canvas.clientHeight, ratio, state.selection);
  if (state.gesture?.pageId === page.id && state.gesture.kind === "lasso" && state.gesture.points.length > 1) {
    const points = state.gesture.points;
    context.save();
    context.scale(ratio, ratio);
    context.strokeStyle = "#1c6258";
    context.lineWidth = 1.4;
    context.setLineDash([5, 4]);
    context.beginPath();
    context.moveTo(points[0].x * canvas.clientWidth, points[0].y * canvas.clientHeight);
    for (let index = 1; index < points.length; index += 1) context.lineTo(points[index].x * canvas.clientWidth, points[index].y * canvas.clientHeight);
    context.stroke();
    context.restore();
  }
  if (state.laserTrack?.pageId === page.id && state.laserTrack.points.length > 1) {
    context.save();
    context.scale(ratio, ratio);
    context.shadowBlur = 12;
    context.shadowColor = "#f2473f";
    context.strokeStyle = "#ee4b43";
    context.lineWidth = 3;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    context.moveTo(state.laserTrack.points[0].x * canvas.clientWidth, state.laserTrack.points[0].y * canvas.clientHeight);
    for (const point of state.laserTrack.points.slice(1)) context.lineTo(point.x * canvas.clientWidth, point.y * canvas.clientHeight);
    context.stroke();
    context.restore();
  }
}

function redrawPage(pageId = state.activePageId) {
  const page = state.document?.pages.find(item => item.id === pageId);
  const shell = page && $(`.page-shell[data-page-id="${page.id}"]`, elements.pages);
  if (page && shell) drawPage(page, shell);
}

function pointFromEvent(event, canvas) {
  const bounds = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    p: Math.max(0.08, Math.min(1, event.pressure || 0.5)),
    t: Date.now(),
  };
}

function pushHistory(page) {
  page.history ||= { past: [], future: [] };
  page.history.past.push(structuredClone(page.strokes || []));
  page.history.future = [];
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const page = currentPage();
  $("#undoButton").disabled = !page?.history?.past?.length;
  $("#redoButton").disabled = !page?.history?.future?.length;
  $("#undoButton").classList.toggle("disabled", $("#undoButton").disabled);
  $("#redoButton").classList.toggle("disabled", $("#redoButton").disabled);
}

function scheduleSave() {
  if (!state.document) return;
  setSaveStatus("saving");
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(persistDocument, 300);
}

function persistDocument() {
  if (!state.document) return state.saveQueue;
  const snapshot = structuredClone(state.document);
  snapshot.updatedAt = Date.now();
  state.saveQueue = state.saveQueue.then(() => saveDocumentRecord(snapshot)).then(() => {
    if (state.document?.id === snapshot.id) {
      state.document.updatedAt = snapshot.updatedAt;
      setSaveStatus("saved");
    }
  }).catch(error => {
    setSaveStatus("error");
    showToast(`تعذّر حفظ التعديلات محلياً: ${safeErrorMessage(error)}`);
  });
  return state.saveQueue;
}

function flushSave() {
  clearTimeout(state.saveTimer);
  return persistDocument();
}

function updateThumbnailForPage(page) {
  const card = $(`.thumbnail-card[data-page-id="${page.id}"]`, elements.thumbnails);
  const canvas = card && $(".thumbnail-canvas", card);
  if (canvas) {
    canvas.dataset.rendered = "";
    renderThumbnail(page, card.dataset.pageIndex).catch(error => showToast(`تعذر تحديث المصغّر: ${safeErrorMessage(error)}`));
  }
}

function screenDistance(point, other, width, height) {
  return Math.hypot((point.x - other.x) * width, (point.y - other.y) * height);
}

function nearestStrokeIndex(page, point, canvas, threshold = 18) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  let bestIndex = -1;
  let bestDistance = threshold;
  page.strokes.forEach((stroke, index) => {
    for (let pointIndex = 0; pointIndex < stroke.points.length; pointIndex += 1) {
      const distance = screenDistance(point, stroke.points[pointIndex], width, height);
      if (distance < bestDistance) { bestDistance = distance; bestIndex = index; }
    }
  });
  return bestIndex;
}

function splitStrokeAround(stroke, point, width, height, radius) {
  const segments = [];
  let segment = [];
  for (const sample of stroke.points) {
    if (screenDistance(point, sample, width, height) > radius) segment.push(sample);
    else {
      if (segment.length > 1) segments.push({ ...stroke, id: makeId(), points: segment });
      segment = [];
    }
  }
  if (segment.length > 1) segments.push({ ...stroke, id: makeId(), points: segment });
  return segments;
}

function handleErase(page, point, canvas) {
  if (state.eraseMode === "stroke") {
    const index = nearestStrokeIndex(page, point, canvas, 23);
    if (index >= 0) {
      const [removed] = page.strokes.splice(index, 1);
      state.selection.delete(removed.id);
      drawPage(page, canvas.closest(".page-shell"));
    }
  } else {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const radius = Math.max(12, state.size * 3);
    let changed = false;
    page.strokes = page.strokes.flatMap(stroke => {
      const intersects = stroke.points.some(sample => screenDistance(point, sample, width, height) <= radius);
      if (!intersects) return [stroke];
      changed = true;
      return splitStrokeAround(stroke, point, width, height, radius);
    });
    if (changed) {
      state.selection.clear();
      drawPage(page, canvas.closest(".page-shell"));
    }
  }
}

function pointInPolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const current = polygon[i], previous = polygon[j];
    const crosses = ((current.y > point.y) !== (previous.y > point.y)) &&
      (point.x < (previous.x - current.x) * (point.y - current.y) / (previous.y - current.y || 1e-9) + current.x);
    if (crosses) inside = !inside;
  }
  return inside;
}

function updateSelection(page) {
  state.selection.clear();
  for (const stroke of page.strokes) {
    const center = stroke.points[Math.floor(stroke.points.length / 2)];
    if (center && pointInPolygon(center, state.gesture.points)) state.selection.add(stroke.id);
  }
  state.selectionBounds = getSelectionBounds(page);
  elements.selectionActions.hidden = state.selection.size === 0;
}

function getSelectionBounds(page) {
  const points = page.strokes.filter(stroke => state.selection.has(stroke.id)).flatMap(stroke => stroke.points);
  if (!points.length) return null;
  return {
    minX: Math.min(...points.map(point => point.x)), maxX: Math.max(...points.map(point => point.x)),
    minY: Math.min(...points.map(point => point.y)), maxY: Math.max(...points.map(point => point.y)),
  };
}

function isInSelection(point) {
  const bounds = state.selectionBounds;
  return bounds && point.x >= bounds.minX - 0.025 && point.x <= bounds.maxX + 0.025 &&
    point.y >= bounds.minY - 0.025 && point.y <= bounds.maxY + 0.025;
}

function makeShapePoints(points, width, height) {
  if (points.length < 3) return null;
  const first = points[0], last = points[points.length - 1];
  const xValues = points.map(point => point.x), yValues = points.map(point => point.y);
  const left = Math.min(...xValues), right = Math.max(...xValues);
  const top = Math.min(...yValues), bottom = Math.max(...yValues);
  const boxWidth = (right - left) * width, boxHeight = (bottom - top) * height;
  if (Math.hypot((last.x - first.x) * width, (last.y - first.y) * height) < 12) return null;
  if (Math.min(boxWidth, boxHeight) < Math.max(boxWidth, boxHeight) * 0.075) return [first, last];
  const closed = screenDistance(first, last, width, height) < Math.max(boxWidth, boxHeight) * 0.3;
  if (!closed) return null;
  const corners = points.filter((point, index) => index > 1 && index < points.length - 2 &&
    screenDistance(point, points[index - 2], width, height) > Math.max(boxWidth, boxHeight) * 0.25).length;
  if (corners <= 3 && points.length < 90) {
    return [
      { x: (left + right) / 2, y: top, p: 0.5, t: Date.now() },
      { x: right, y: bottom, p: 0.5, t: Date.now() },
      { x: left, y: bottom, p: 0.5, t: Date.now() },
      { x: (left + right) / 2, y: top, p: 0.5, t: Date.now() },
    ];
  }
  const ratio = boxWidth / Math.max(1, boxHeight);
  if (ratio > 0.78 && ratio < 1.28) {
    return Array.from({ length: 49 }, (_, index) => {
      const angle = index / 48 * Math.PI * 2;
      return { x: (left + right) / 2 + Math.cos(angle) * (right - left) / 2, y: (top + bottom) / 2 + Math.sin(angle) * (bottom - top) / 2, p: 0.5, t: Date.now() };
    });
  }
  return [
    { x: left, y: top, p: 0.5, t: Date.now() }, { x: right, y: top, p: 0.5, t: Date.now() },
    { x: right, y: bottom, p: 0.5, t: Date.now() }, { x: left, y: bottom, p: 0.5, t: Date.now() },
    { x: left, y: top, p: 0.5, t: Date.now() },
  ];
}

function eventPointPressure(event, previous) {
  if (event.pressure > 0.04) return Math.max(0.08, event.pressure);
  if (!previous) return 0.48;
  const distance = Math.hypot(event.clientX - previous.clientX, event.clientY - previous.clientY);
  const elapsed = Math.max(1, Date.now() - previous.time);
  const speed = distance / elapsed;
  return Math.max(0.18, Math.min(0.78, 0.75 - speed * 0.12));
}

function startGesture(event, canvas) {
  const isTouch = event.pointerType === "touch";
  if ((isTouch && !state.fingerDraw) || (event.pointerType === "mouse" && state.tool !== "laser")) return;
  const page = state.document?.pages.find(item => item.id === canvas.dataset.pageId);
  if (!page) return;
  const point = pointFromEvent(event, canvas);
  setActivePage(page.id, Number(canvas.closest(".page-shell").dataset.pageIndex));
  if (state.tool === "laser") {
    event.preventDefault();
    state.laserTrack = { pageId: page.id, points: [point] };
    canvas.setPointerCapture(event.pointerId);
    state.gesture = { pointerId: event.pointerId, pageId: page.id, kind: "laser" };
    return;
  }
  if (state.tool === "eraser") {
    event.preventDefault();
    pushHistory(page);
    state.gesture = { pointerId: event.pointerId, pageId: page.id, kind: "eraser", canvas };
    canvas.setPointerCapture(event.pointerId);
    handleErase(page, point, canvas);
    scheduleSave();
    return;
  }
  if (state.tool === "lasso") {
    event.preventDefault();
    if (state.selection.size && isInSelection(point)) {
      pushHistory(page);
      state.gesture = { pointerId: event.pointerId, pageId: page.id, kind: "move", canvas, previous: point };
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    state.selection.clear();
    elements.selectionActions.hidden = true;
    state.gesture = { pointerId: event.pointerId, pageId: page.id, kind: "lasso", canvas, points: [point] };
    canvas.setPointerCapture(event.pointerId);
    drawPage(page, canvas.closest(".page-shell"));
    return;
  }
  event.preventDefault();
  pushHistory(page);
  const pressure = eventPointPressure(event);
  state.gesture = {
    pointerId: event.pointerId,
    pageId: page.id,
    kind: "stroke",
    canvas,
    startTime: Date.now(),
    previous: { clientX: event.clientX, clientY: event.clientY, time: Date.now() },
    stroke: { id: makeId(), tool: state.tool, color: state.color, size: state.size, points: [{ ...point, p: pressure }] },
  };
  state.selection.clear();
  elements.selectionActions.hidden = true;
  canvas.setPointerCapture(event.pointerId);
  drawPage(page, canvas.closest(".page-shell"));
}

function moveGesture(event, canvas) {
  const gesture = state.gesture;
  if (!gesture || gesture.pointerId !== event.pointerId || gesture.pageId !== canvas.dataset.pageId) return;
  const page = state.document?.pages.find(item => item.id === gesture.pageId);
  if (!page) return;
  const point = pointFromEvent(event, canvas);
  if (gesture.kind === "laser") {
    event.preventDefault();
    state.laserTrack.points.push(point);
    redrawPage(page.id);
    return;
  }
  if (gesture.kind === "eraser") {
    event.preventDefault();
    handleErase(page, point, canvas);
    scheduleSave();
    return;
  }
  if (gesture.kind === "lasso") {
    event.preventDefault();
    gesture.points.push(point);
    drawPage(page, canvas.closest(".page-shell"));
    return;
  }
  if (gesture.kind === "move") {
    event.preventDefault();
    const dx = point.x - gesture.previous.x, dy = point.y - gesture.previous.y;
    for (const stroke of page.strokes) if (state.selection.has(stroke.id)) {
      stroke.points = stroke.points.map(sample => ({ ...sample, x: sample.x + dx, y: sample.y + dy }));
    }
    gesture.previous = point;
    state.selectionBounds = getSelectionBounds(page);
    drawPage(page, canvas.closest(".page-shell"));
    updateThumbnailForPage(page);
    scheduleSave();
    return;
  }
  if (gesture.kind === "stroke") {
    event.preventDefault();
    const pressure = eventPointPressure(event, gesture.previous);
    gesture.stroke.points.push({ ...point, p: pressure });
    gesture.previous = { clientX: event.clientX, clientY: event.clientY, time: Date.now() };
    drawPage(page, canvas.closest(".page-shell"));
  }
}

function endGesture(event) {
  const gesture = state.gesture;
  if (!gesture || gesture.pointerId !== event.pointerId) return;
  const page = state.document?.pages.find(item => item.id === gesture.pageId);
  if (!page) { state.gesture = null; return; }
  const shell = $(`.page-shell[data-page-id="${page.id}"]`, elements.pages);
  if (gesture.kind === "stroke") {
    const duration = Date.now() - gesture.startTime;
    const shapedPoints = duration >= 500 ? makeShapePoints(gesture.stroke.points, gesture.canvas.clientWidth, gesture.canvas.clientHeight) : null;
    if (shapedPoints) gesture.stroke.points = shapedPoints;
    if (gesture.stroke.points.length > 1) {
      page.strokes.push(gesture.stroke);
      updateThumbnailForPage(page);
      scheduleSave();
    } else {
      page.history.past.pop();
    }
  } else if (gesture.kind === "lasso") {
    updateSelection(page);
    if (state.selection.size) showToast(`تم تحديد ${state.selection.size} رسمة`);
  } else if (gesture.kind === "move") {
    updateThumbnailForPage(page);
    scheduleSave();
  } else if (gesture.kind === "laser") {
    clearTimeout(state.laserTimer);
    state.laserTimer = setTimeout(() => {
      state.laserTrack = null;
      redrawPage(page.id);
    }, 2000);
  }
  state.gesture = null;
  if (shell) drawPage(page, shell);
  updateHistoryButtons();
}

function cancelGesture(event) {
  if (state.gesture?.pointerId !== event.pointerId) return;
  const gesture = state.gesture;
  if (gesture.kind === "stroke") {
    const page = state.document?.pages.find(item => item.id === gesture.pageId);
    if (page) page.history.past.pop();
  }
  state.gesture = null;
}

function undoRedo(direction) {
  const page = currentPage();
  if (!page) return;
  page.history ||= { past: [], future: [] };
  const from = direction === "undo" ? page.history.past : page.history.future;
  const to = direction === "undo" ? page.history.future : page.history.past;
  if (!from.length) return;
  to.push(structuredClone(page.strokes));
  page.strokes = from.pop();
  state.selection.clear();
  elements.selectionActions.hidden = true;
  redrawPage(page.id);
  updateThumbnailForPage(page);
  updateHistoryButtons();
  scheduleSave();
}

function setTool(tool) {
  state.tool = tool;
  $$(".tool-button[data-tool]").forEach(button => button.classList.toggle("selected", button.dataset.tool === tool));
  elements.eraserMode.hidden = tool !== "eraser";
  elements.eraserMode.textContent = state.eraseMode === "stroke" ? "خط كامل" : "جزئي";
}

function setColor(color) {
  state.color = color;
  $$(".color-swatch").forEach(swatch => swatch.classList.toggle("active", swatch.dataset.color.toLowerCase() === color.toLowerCase()));
  $("#customColor").value = color;
}

function applySelection(action) {
  const page = currentPage();
  if (!page || !state.selection.size) return;
  pushHistory(page);
  const selected = page.strokes.filter(stroke => state.selection.has(stroke.id));
  if (action === "delete") {
    page.strokes = page.strokes.filter(stroke => !state.selection.has(stroke.id));
    state.selection.clear();
    state.selectionBounds = null;
    elements.selectionActions.hidden = true;
  } else if (action === "color") {
    selected.forEach(stroke => { stroke.color = state.color; });
  } else if (action === "scale") {
    const bounds = getSelectionBounds(page);
    const centerX = (bounds.minX + bounds.maxX) / 2, centerY = (bounds.minY + bounds.maxY) / 2;
    selected.forEach(stroke => {
      stroke.points = stroke.points.map(point => ({ ...point, x: centerX + (point.x - centerX) * 1.18, y: centerY + (point.y - centerY) * 1.18 }));
      stroke.size *= 1.18;
    });
  }
  state.selectionBounds = getSelectionBounds(page);
  redrawPage(page.id);
  updateThumbnailForPage(page);
  scheduleSave();
}

function scrollToPage(pageId) {
  const shell = $(`.page-shell[data-page-id="${pageId}"]`, elements.pages);
  if (shell) shell.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function addBlankPage(style) {
  const page = { id: makeId(), kind: "blank", style, strokes: [], history: { past: [], future: [] }, bookmarked: false };
  const oldIndex = state.document.pages.findIndex(item => item.id === state.activePageId);
  state.document.pages.splice(oldIndex < 0 ? state.document.pages.length : oldIndex + 1, 0, page);
  state.activePageId = page.id;
  renderPages();
  renderThumbnails();
  scheduleSave();
  setTimeout(() => scrollToPage(page.id), 40);
  elements.pageDialog.close();
}

async function deletePage(pageId) {
  if (state.document.pages.length <= 1) {
    showToast("يجب أن يحتوي المستند على صفحة واحدة على الأقل.");
    return;
  }
  const index = state.document.pages.findIndex(page => page.id === pageId);
  if (index < 0) return;
  const confirmed = await askConfirm("حذف الصفحة؟", "سيُحذف محتوى هذه الصفحة من المستند.", "حذف الصفحة");
  if (!confirmed) return;
  state.document.pages.splice(index, 1);
  state.activePageId = state.document.pages[Math.min(index, state.document.pages.length - 1)].id;
  renderPages();
  renderThumbnails();
  scheduleSave();
}

function toggleBookmark(pageId) {
  const page = state.document.pages.find(item => item.id === pageId);
  if (!page) return;
  page.bookmarked = !page.bookmarked;
  const card = $(`.thumbnail-card[data-page-id="${pageId}"]`, elements.thumbnails);
  const button = card && $(".bookmark-page", card);
  if (button) {
    button.classList.toggle("bookmarked", page.bookmarked);
    button.setAttribute("aria-label", page.bookmarked ? "إزالة العلامة المرجعية" : "إضافة علامة مرجعية");
  }
  scheduleSave();
}

function addPdfPageBackground(pdfPage, page, pdfWidth, pdfHeight) {
  if (page.kind === "blank" && page.style === "lined") {
    for (let y = 50; y < pdfHeight; y += 26) pdfPage.drawLine({ start: { x: 0, y: pdfHeight - y }, end: { x: pdfWidth, y: pdfHeight - y }, thickness: 0.45, color: PDFLib.rgb(0.86, 0.9, 0.87) });
  } else if (page.kind === "blank" && page.style === "grid") {
    for (let x = 0; x < pdfWidth; x += 20) pdfPage.drawLine({ start: { x, y: 0 }, end: { x, y: pdfHeight }, thickness: 0.35, color: PDFLib.rgb(0.87, 0.9, 0.87) });
    for (let y = 0; y < pdfHeight; y += 20) pdfPage.drawLine({ start: { x: 0, y }, end: { x: pdfWidth, y }, thickness: 0.35, color: PDFLib.rgb(0.87, 0.9, 0.87) });
  }
}

function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return PDFLib.rgb(parseInt(value.slice(0, 2), 16) / 255, parseInt(value.slice(2, 4), 16) / 255, parseInt(value.slice(4, 6), 16) / 255);
}

function exportStroke(pdfPage, stroke, width, height, pageWidth, pageHeight) {
  const color = hexToRgb(stroke.color);
  const highlighter = stroke.tool === "highlighter";
  const toPdfPoint = point => ({ x: point.x * pageWidth, y: pageHeight - point.y * pageHeight });
  const ratio = pageWidth / width;
  const thickness = Math.max(0.35, stroke.size * ratio * (highlighter ? 1.7 : 0.9));
  const opacity = highlighter ? 0.28 : 1;
  const points = stroke.points.map(toPdfPoint);
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    if (index) {
      const previous = points[index - 1];
      const pressure = ((stroke.points[index].p || 0.5) + (stroke.points[index - 1].p || 0.5)) / 2;
      pdfPage.drawLine({
        start: previous, end: current, thickness: Math.max(0.3, thickness * (highlighter ? 1 : 0.55 + pressure)),
        color, opacity, lineCap: PDFLib.LineCapStyle?.Round,
      });
    }
    if (points.length === 1) pdfPage.drawCircle({ x: current.x, y: current.y, size: thickness / 2, color, opacity });
  }
}

async function exportPdf() {
  if (!state.document) return;
  const button = $("#exportButton");
  button.disabled = true;
  button.innerHTML = "… <span>جارٍ التصدير</span>";
  try {
    const output = await PDFLib.PDFDocument.create();
    const source = state.pdf ? await PDFLib.PDFDocument.load(await state.document.blob.arrayBuffer()) : null;
    for (const [index, page] of state.document.pages.entries()) {
      let outputPage;
      if (page.kind === "pdf" && source) {
        [outputPage] = await output.copyPages(source, [page.sourceIndex]);
        output.addPage(outputPage);
      } else {
        outputPage = output.addPage([A4.width, A4.height]);
      }
      const { width, height } = outputPage.getSize();
      addPdfPageBackground(outputPage, page, width, height);
      const shell = $(`.page-shell[data-page-id="${page.id}"]`, elements.pages);
      const displayWidth = shell?.clientWidth || 794;
      for (const stroke of page.strokes || []) exportStroke(outputPage, stroke, displayWidth, displayWidth * height / width, width, height);
      if (index % 10 === 9) await new Promise(resolve => setTimeout(resolve, 0));
    }
    const bytes = await output.save();
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${state.document.title || "NEXORA-Notes"}.pdf`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    showToast("تم تصدير نسخة PDF مع الملاحظات.");
  } catch (error) {
    showToast(`تعذر تصدير الملف: ${safeErrorMessage(error)}`);
  } finally {
    button.disabled = false;
    button.innerHTML = "↓ <span>تصدير PDF</span>";
  }
}

function setTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("nexora-theme", next);
}

function enableToolbarDrag() {
  const handle = $("#dragToolbarButton");
  handle.addEventListener("pointerdown", event => {
    if (window.matchMedia("(max-width: 760px)").matches) return;
    const rect = elements.toolbar.getBoundingClientRect();
    state.drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
    elements.toolbar.classList.add("dragging");
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", event => {
    if (!state.drag || state.drag.pointerId !== event.pointerId) return;
    const left = Math.max(10, Math.min(window.innerWidth - elements.toolbar.offsetWidth - 10, state.drag.left + event.clientX - state.drag.x));
    const top = Math.max(10, Math.min(window.innerHeight - elements.toolbar.offsetHeight - 10, state.drag.top + event.clientY - state.drag.y));
    elements.toolbar.style.left = `${left}px`;
    elements.toolbar.style.top = `${top}px`;
    elements.toolbar.style.bottom = "auto";
    elements.toolbar.style.transform = "none";
  });
  const end = event => {
    if (state.drag?.pointerId === event.pointerId) {
      state.drag = null;
      elements.toolbar.classList.remove("dragging");
    }
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}

function attachEvents() {
  $("#emptyImportButton").addEventListener("click", () => elements.fileInput.click());
  $("#libraryImportButton").addEventListener("click", () => elements.fileInput.click());
  elements.fileInput.addEventListener("change", () => importPdf(elements.fileInput.files[0]));
  elements.search.addEventListener("input", () => { state.libraryFilter = elements.search.value; renderLibrary(); });
  elements.libraryGrid.addEventListener("click", event => {
    const deleteButton = event.target.closest("[data-delete-doc]");
    if (deleteButton) {
      event.stopPropagation();
      removeDocument(Number(deleteButton.dataset.deleteDoc));
      return;
    }
    const card = event.target.closest("[data-document-id]");
    if (card) openDocument(Number(card.dataset.documentId));
  });
  $("#backButton").addEventListener("click", async () => {
    if (state.document) await flushSave();
    state.pageObserver?.disconnect();
    state.visibleObserver?.disconnect();
    state.thumbnailObserver?.disconnect();
    try {
      if (state.pdf) await state.pdf.destroy();
    } catch (error) {
      showToast(`تعذّر إغلاق ملف PDF: ${safeErrorMessage(error)}`);
      return;
    }
    state.pdf = null;
    await reloadLibrary();
    setLibraryVisible();
  });
  $("#insertPageButton").addEventListener("click", () => elements.pageDialog.showModal());
  $$(".paper-option").forEach(button => button.addEventListener("click", () => addBlankPage(button.dataset.pageStyle)));
  $("#exportButton").addEventListener("click", exportPdf);
  $("#themeButton").addEventListener("click", setTheme);
  $("#focusButton").addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch (error) {
      showToast(`تعذر تفعيل ملء الشاشة: ${safeErrorMessage(error)}`);
    }
  });
  $("#closeRailButton").addEventListener("click", () => elements.rail.classList.toggle("collapsed"));
  $("#hintCloseButton").addEventListener("click", () => $("#readerHint").classList.add("dismissed"));
  $("#moreButton").addEventListener("click", () => elements.rail.classList.toggle("collapsed"));
  elements.thumbnails.addEventListener("click", event => {
    const card = event.target.closest(".thumbnail-card");
    if (!card) return;
    if (event.target.closest(".bookmark-page")) { toggleBookmark(card.dataset.pageId); return; }
    if (event.target.closest(".remove-page")) { deletePage(card.dataset.pageId); return; }
    scrollToPage(card.dataset.pageId);
  });
  elements.thumbnails.addEventListener("keydown", event => {
    const card = event.target.closest(".thumbnail-card");
    if (card && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); scrollToPage(card.dataset.pageId); }
  });
  elements.pages.addEventListener("pointerdown", event => {
    const canvas = event.target.closest(".ink-layer");
    if (canvas) startGesture(event, canvas);
  });
  elements.pages.addEventListener("pointermove", event => {
    const canvas = event.target.closest(".ink-layer");
    if (canvas) moveGesture(event, canvas);
  });
  elements.pages.addEventListener("pointerup", endGesture);
  elements.pages.addEventListener("pointercancel", cancelGesture);
  elements.pages.addEventListener("lostpointercapture", cancelGesture);
  $$(".tool-button[data-tool]").forEach(button => button.addEventListener("click", () => setTool(button.dataset.tool)));
  $$(".color-swatch").forEach(button => button.addEventListener("click", () => setColor(button.dataset.color)));
  $("#customColor").addEventListener("input", event => setColor(event.target.value));
  $$(".size-button").forEach(button => button.addEventListener("click", () => {
    state.size = Number(button.dataset.size);
    $$(".size-button").forEach(item => item.classList.toggle("active", item === button));
  }));
  elements.eraserMode.addEventListener("click", () => {
    state.eraseMode = state.eraseMode === "stroke" ? "partial" : "stroke";
    elements.eraserMode.textContent = state.eraseMode === "stroke" ? "خط كامل" : "جزئي";
    showToast(state.eraseMode === "stroke" ? "الممحاة تمسح الخط كاملاً." : "الممحاة تمسح جزءاً من الخط.");
  });
  elements.fingerButton.addEventListener("click", () => {
    state.fingerDraw = !state.fingerDraw;
    elements.fingerButton.setAttribute("aria-pressed", String(state.fingerDraw));
    elements.reader.classList.toggle("finger-draw", state.fingerDraw);
    showToast(state.fingerDraw ? "الرسم بالإصبع مفعّل؛ اللمس لن يمرّر الصفحة." : "اللمس للتنقّل، والقلم للكتابة.");
  });
  $("#undoButton").addEventListener("click", () => undoRedo("undo"));
  $("#redoButton").addEventListener("click", () => undoRedo("redo"));
  elements.selectionColor.addEventListener("click", () => applySelection("color"));
  elements.selectionScale.addEventListener("click", () => applySelection("scale"));
  elements.deleteSelection.addEventListener("click", () => applySelection("delete"));
  $("#libraryGrid").addEventListener("dragover", event => event.preventDefault());
  const dropZone = $("#dropZone");
  let dragDepth = 0;
  window.addEventListener("dragenter", event => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types).includes("Files")) return;
    dragDepth += 1;
    dropZone.classList.add("visible");
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropZone.classList.remove("visible");
  });
  window.addEventListener("dragover", event => event.preventDefault());
  window.addEventListener("drop", event => {
    event.preventDefault();
    dragDepth = 0;
    dropZone.classList.remove("visible");
    const file = [...(event.dataTransfer?.files || [])].find(item => item.type === "application/pdf" || item.name.toLowerCase().endsWith(".pdf"));
    if (file) importPdf(file);
  });
  window.addEventListener("online", updateConnection);
  window.addEventListener("offline", updateConnection);
  window.addEventListener("resize", () => {
    if (!state.document) return;
    for (const shell of $$(".page-shell", elements.pages)) {
      const canvas = $(".page-pdf-canvas", shell);
      if (canvas?.dataset.rendered) {
        canvas.dataset.rendered = "";
        state.pageObserver.unobserve(shell);
        state.pageObserver.observe(shell);
      }
    }
  });
  document.addEventListener("keydown", event => {
    if (!state.document || event.target.matches("input,textarea")) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === "z") { event.preventDefault(); undoRedo(event.shiftKey ? "redo" : "undo"); }
    else if (modifier && event.key.toLowerCase() === "y") { event.preventDefault(); undoRedo("redo"); }
    else if (event.key === "Escape" && state.selection.size) { state.selection.clear(); elements.selectionActions.hidden = true; redrawPage(); }
  });
  enableToolbarDrag();
}

function updateConnection() {
  const online = navigator.onLine;
  elements.connection.classList.toggle("offline", !online);
  elements.connection.querySelector("span").textContent = online ? "جاهز للعمل دون اتصال" : "وضع عدم الاتصال";
}

async function registerOfflineSupport() {
  if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) return;
  try {
    const registration = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    const worker = registration.installing;
    if (worker) {
      worker.addEventListener("statechange", () => {
        if (worker.state === "activated") showToast("حُفظت ملفات NEXORA للعمل دون اتصال.");
        if (worker.state === "redundant") showToast("تعذر تخزين مكتبات التطبيق؛ اتصل بالإنترنت ثم أعد تحميل الصفحة.");
      });
    }
  } catch (error) {
    showToast(`تعذّر إعداد العمل دون اتصال: ${safeErrorMessage(error)}`);
  }
}

async function start() {
  try {
    state.db = await openDatabase();
    const savedTheme = localStorage.getItem("nexora-theme");
    if (savedTheme === "dark") document.documentElement.dataset.theme = "dark";
    attachEvents();
    updateConnection();
    await reloadLibrary();
    await registerOfflineSupport();
    if (!("serviceWorker" in navigator)) showToast("هذا المتصفح لا يدعم التثبيت والعمل دون اتصال.");
  } catch (error) {
    showToast(`تعذر تشغيل المكتبة المحلية: ${safeErrorMessage(error)}`);
  }
}

start();
