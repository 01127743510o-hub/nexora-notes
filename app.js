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
  dockSide: "left",
  fingerDraw: false,
  touchLock: false,
  pressureSensitivity: true,
  eraseMode: "stroke",
  snapshotClipboard: null,
  snapshotCache: new Map(),
  activePageId: null,
  selection: new Set(),
  selectionBounds: null,
  gesture: null,
  zoom: 1,
  panX: 0,
  panY: 0,
  panAnimationFrame: 0,
  isPenNavMode: false,
  penNavTimer: 0,
  penControlsHideTimer: 0,
  penNavAnchor: null,
  touchPoints: new Map(),
  touchPan: null,
  pinch: null,
  pageObserver: null,
  visibleObserver: null,
  thumbnailObserver: null,
  zoomObserver: null,
  saveTimer: 0,
  saveQueue: Promise.resolve(),
  toastTimer: 0,
  libraryFilter: "",
  laserFrame: 0,
  laserTrack: null,
  timer: { mode: "study", remaining: 25 * 60, running: false, endsAt: 0, interval: 0 },
};

let currentColor = "#202b28";
let currentSize = 8;
let activeColorSource = "auto";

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
  zoomSurface: $("#pagesZoomSurface"),
  pages: $("#pagesContainer"),
  thumbnails: $("#thumbnailList"),
  rail: $("#thumbnailRail"),
  toolbar: $("#floatingToolbar"),
  pageCounter: $("#pageCounter"),
  progress: $("#readingProgress"),
  progressFill: $("#readingProgressFill"),
  progressSummary: $("#readingProgressSummary"),
  dockSideButton: $("#dockSideButton"),
  fingerButton: $("#fingerDrawButton"),
  touchLockButton: $("#touchLockButton"),
  pressureButton: $("#pressureButton"),
  snapshotButton: $('.tool-button[data-tool="snapshot"]'),
  eraserMenu: $("#eraserMenuWrap"),
  eraserMode: $("#eraserModeButton"),
  eraserOptions: $("#eraserOptions"),
  selectionActions: $("#selectionActions"),
  selectionColor: $("#selectionColorButton"),
  selectionScale: $("#selectionScaleButton"),
  deleteSelection: $("#deleteSelectionButton"),
  toast: $("#toast"),
  pageDialog: $("#pageDialog"),
  exportDialog: $("#exportDialog"),
  annotatedPageCount: $("#annotatedPageCount"),
  studyTimer: $("#studyTimer"),
  timerToggle: $("#timerToggleButton"),
  timerMode: $("#timerMode"),
  timerDisplay: $("#timerDisplay"),
  timerStart: $("#timerStartButton"),
  confirmDialog: $("#confirmDialog"),
  confirmTitle: $("#confirmTitle"),
  confirmMessage: $("#confirmMessage"),
  confirmAction: $("#confirmAction"),
  connection: $("#connectionStatus"),
  zoomOut: $("#zoomOutButton"),
  zoomIn: $("#zoomInButton"),
  zoomReset: $("#zoomResetButton"),
  zoomLevel: $("#zoomLevel"),
  penNavRing: $("#penNavRing"),
  penZoomControls: $("#penZoomControls"),
  penZoomIn: $("#penZoomInButton"),
  penZoomOut: $("#penZoomOutButton"),
  penZoomReset: $("#penZoomResetButton"),
  penZoomLevel: $("#penZoomLevel"),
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

function setTooltip(element, text) {
  element.dataset.tooltip = text;
  element.title = text;
}

function setLibraryVisible() {
  elements.reader.hidden = true;
  elements.library.hidden = false;
  state.document = null;
  state.pdf = null;
  state.activePageId = null;
  state.selection.clear();
  elements.reader.classList.remove("dock-left", "dock-right", "rail-collapsed");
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
      id: makeId(), kind: "pdf", sourceIndex: index, strokes: [], images: [], history: { past: [], future: [] }, bookmarked: false,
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
    state.snapshotCache.clear();
    state.pdf = null;
    state.document = record;
    for (const page of state.document.pages) {
      page.strokes ||= [];
      page.images ||= [];
      page.history ||= { past: [], future: [] };
    }
    state.pdf = await pdfjsLib.getDocument({ data: await record.blob.arrayBuffer() }).promise;
    state.activePageId = record.pages[0]?.id || null;
    state.selection.clear();
    elements.title.textContent = record.title;
    elements.library.hidden = true;
    elements.reader.hidden = false;
    elements.reader.classList.toggle("rail-collapsed", elements.rail.classList.contains("collapsed"));
    setDockSide(state.dockSide);
    stopPanAnimation();
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    clearPenNavTimer();
    clearTimeout(state.penControlsHideTimer);
    state.penControlsHideTimer = 0;
    state.isPenNavMode = false;
    elements.penNavRing.hidden = true;
    elements.penZoomControls.hidden = true;
    state.touchPoints.clear();
    state.touchPan = null;
    state.pinch = null;
    elements.pagesViewport.scrollTop = 0;
    elements.pagesViewport.scrollLeft = 0;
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
    const paperStyle = page.style === "lined" ? "lined-ar" : ["lined-ar", "lined-en", "grid", "cornell"].includes(page.style) ? page.style : "";
    shell.innerHTML = `<div class="blank-page ${paperStyle}"></div><canvas class="ink-layer" aria-label="طبقة الكتابة"></canvas>`;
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
  updateZoomSurface();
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
  const activeIndex = state.document.pages.findIndex(page => page.id === state.activePageId);
  updatePageCounter(Math.max(0, activeIndex));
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
      const stageWidth = Math.max(220, getViewportContentWidth() - 54);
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
    const width = Math.max(220, Math.min(794, getViewportContentWidth() - 54));
    shell.style.width = `min(${width}px, 100%)`;
    shell.style.aspectRatio = `${A4.width} / ${A4.height}`;
    const ink = $(".ink-layer", shell);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2.5);
    ink.width = Math.ceil(width * pixelRatio);
    ink.height = Math.ceil(width * (A4.height / A4.width) * pixelRatio);
  }
  updateZoomSurface();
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
  const total = state.document.pages.length;
  const pageNumber = Math.max(1, Math.min(total, index + 1));
  const read = pageNumber;
  const remaining = Math.max(0, total - read);
  const percent = total ? Math.round(read / total * 100) : 0;
  elements.pageCounter.textContent = `${pageNumber} / ${total}`;
  elements.progressFill.style.width = `${percent}%`;
  elements.progress.setAttribute("aria-valuenow", String(percent));
  elements.progress.setAttribute("aria-valuetext", `${percent}%، ${read} صفحات مقروءة، ${remaining} متبقية`);
  elements.progressSummary.textContent = `${percent}% · ${read}/${total} · ${remaining} متبقية`;
}

function getViewportContentWidth() {
  const styles = getComputedStyle(elements.pagesViewport);
  const horizontalPadding = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
  return Math.max(220, elements.pagesViewport.clientWidth - horizontalPadding);
}

function updateZoomControls() {
  const percentage = `${Math.round(state.zoom * 100)}%`;
  elements.zoomLevel.value = percentage;
  elements.zoomLevel.textContent = percentage;
  elements.penZoomLevel.value = percentage;
  elements.penZoomLevel.textContent = percentage;
  elements.zoomOut.disabled = state.zoom <= 0.5;
  elements.zoomIn.disabled = state.zoom >= 3;
  elements.penZoomIn.disabled = state.zoom >= 3;
  elements.penZoomOut.disabled = state.zoom <= 0.5;
}

function getViewportContentSize() {
  const styles = getComputedStyle(elements.pagesViewport);
  return {
    width: getViewportContentWidth(),
    height: Math.max(1, elements.pagesViewport.clientHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom)),
  };
}

function clampPagePan() {
  const viewportSize = getViewportContentSize();
  const contentWidth = elements.pages.offsetWidth * state.zoom;
  const contentHeight = elements.pages.offsetHeight * state.zoom;
  const remainingX = viewportSize.width - contentWidth;
  const remainingY = viewportSize.height - contentHeight;
  state.panX = remainingX >= 0 ? remainingX / 2 : Math.max(remainingX, Math.min(0, state.panX));
  state.panY = remainingY >= 0 ? remainingY / 2 : Math.max(remainingY, Math.min(0, state.panY));
}

function applyPageTransform() {
  elements.pages.style.setProperty("--pan-x", `${state.panX}px`);
  elements.pages.style.setProperty("--pan-y", `${state.panY}px`);
  elements.pages.style.setProperty("--page-zoom", String(state.zoom));
}

function setPagePan(panX, panY) {
  state.panX = panX;
  state.panY = panY;
  clampPagePan();
  applyPageTransform();
}

function updateZoomSurface() {
  if (!elements.pages || !elements.zoomSurface) return;
  const baseWidth = getViewportContentWidth();
  elements.pages.style.width = `${baseWidth}px`;
  const baseHeight = Math.max(elements.pages.offsetHeight, elements.pages.scrollHeight, 1);
  elements.zoomSurface.style.width = `${baseWidth}px`;
  elements.zoomSurface.style.height = `${baseHeight}px`;
  clampPagePan();
  applyPageTransform();
  updateZoomControls();
}

function changeZoom(nextZoom, anchorX, anchorY) {
  stopPanAnimation();
  const next = Math.max(0.5, Math.min(3, Math.round(nextZoom * 100) / 100));
  if (next === state.zoom) return;
  const viewport = elements.pagesViewport;
  const bounds = viewport.getBoundingClientRect();
  const styles = getComputedStyle(viewport);
  const contentLeft = bounds.left + viewport.clientLeft + parseFloat(styles.paddingLeft);
  const contentTop = bounds.top + viewport.clientTop + parseFloat(styles.paddingTop);
  const contentWidth = getViewportContentWidth();
  const focalX = anchorX ?? contentLeft + contentWidth / 2;
  const focalY = anchorY ?? contentTop + (viewport.clientHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom)) / 2;
  const contentX = (focalX - contentLeft - state.panX) / state.zoom;
  const contentY = (focalY - contentTop - state.panY) / state.zoom;
  state.zoom = next;
  state.panX = focalX - contentLeft - contentX * state.zoom;
  state.panY = focalY - contentTop - contentY * state.zoom;
  updateZoomSurface();
}

function resetPageView() {
  stopPanAnimation();
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  updateZoomSurface();
}

function stopPanAnimation() {
  if (!state.panAnimationFrame) return;
  cancelAnimationFrame(state.panAnimationFrame);
  state.panAnimationFrame = 0;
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
    } else drawPaperTemplate(context, page, width, height);
    drawSnapshotImages(context, page, width, height);
    paintStrokes(context, page.strokes || [], width, height, 1, false);
    canvas.dataset.rendered = "true";
    card.dataset.pageIndex = String(index);
  } finally {
    canvas.dataset.rendering = "";
  }
}

function drawPaperTemplate(context, page, width, height) {
  const style = page.style === "lined" ? "lined-ar" : page.style;
  context.save();
  context.strokeStyle = "#e0e7e2";
  context.lineWidth = 0.6;
  if (style === "grid") {
    for (let x = 0; x < width; x += 12) { context.beginPath(); context.moveTo(x, 0); context.lineTo(x, height); context.stroke(); }
    for (let y = 0; y < height; y += 12) { context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke(); }
  } else if (["lined-ar", "lined-en", "cornell"].includes(style)) {
    for (let y = 16; y < height; y += 14) { context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke(); }
    if (style === "lined-ar" || style === "lined-en") {
      context.strokeStyle = "#d5a39a";
      const x = style === "lined-ar" ? width - 18 : 18;
      context.beginPath();
      context.moveTo(x, 0);
      context.lineTo(x, height);
      context.stroke();
    } else {
      context.strokeStyle = "#9db5aa";
      context.beginPath();
      context.moveTo(width * 0.28, 0);
      context.lineTo(width * 0.28, height * 0.78);
      context.moveTo(0, height * 0.78);
      context.lineTo(width, height * 0.78);
      context.stroke();
    }
  }
  context.restore();
}

function drawSnapshotImages(context, page, width, height, pixelRatio = 1) {
  for (const snapshot of page.images || []) {
    let image = state.snapshotCache.get(snapshot.dataUrl);
    if (!image) {
      image = new Image();
      state.snapshotCache.set(snapshot.dataUrl, image);
      image.addEventListener("load", () => {
        redrawPage(page.id);
        updateThumbnailForPage(page);
      }, { once: true });
      image.addEventListener("error", () => showToast("تعذر عرض لقطة الصفحة المحفوظة."), { once: true });
      image.src = snapshot.dataUrl;
    }
    if (!image.complete || !image.naturalWidth) continue;
    context.save();
    context.scale(pixelRatio, pixelRatio);
    context.drawImage(image, snapshot.x * width, snapshot.y * height, snapshot.width * width, snapshot.height * height);
    context.restore();
  }
}

function paintStrokes(context, strokes, width, height, pixelRatio = 1, selection = null) {
  for (const stroke of strokes) {
    if (!stroke.points?.length) continue;
    const points = stroke.points.map(point => [point.x * width, point.y * height, point.p ?? 0.5]);
    const isHighlighter = stroke.tool === "highlighter";
    const outline = getStroke(points, {
      size: stroke.size * (isHighlighter ? 2 : 1),
      thinning: isHighlighter ? 0.04 : stroke.pressureSensitive === false ? 0 : 0.75,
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
  drawSnapshotImages(context, page, canvas.clientWidth, canvas.clientHeight, ratio);
  const strokes = state.gesture?.pageId === page.id && state.gesture.kind === "stroke"
    ? [...(page.strokes || []), state.gesture.stroke]
    : page.strokes || [];
  paintStrokes(context, strokes, canvas.clientWidth, canvas.clientHeight, ratio, state.selection);
  if (state.gesture?.pageId === page.id && state.gesture.kind === "snapshot" && state.gesture.points.length > 1) {
    const first = state.gesture.points[0], last = state.gesture.points.at(-1);
    const x = Math.min(first.x, last.x) * canvas.clientWidth;
    const y = Math.min(first.y, last.y) * canvas.clientHeight;
    const width = Math.abs(last.x - first.x) * canvas.clientWidth;
    const height = Math.abs(last.y - first.y) * canvas.clientHeight;
    context.save();
    context.scale(ratio, ratio);
    context.fillStyle = "rgba(28, 98, 88, .12)";
    context.strokeStyle = "#1c6258";
    context.lineWidth = 1.5;
    context.setLineDash([6, 4]);
    context.fillRect(x, y, width, height);
    context.strokeRect(x, y, width, height);
    context.restore();
  }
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
    const remaining = state.laserTrack.expiresAt ? Math.max(0, state.laserTrack.expiresAt - Date.now()) / 1800 : 1;
    context.save();
    context.scale(ratio, ratio);
    context.globalAlpha = remaining;
    context.shadowBlur = 14 * remaining;
    context.shadowColor = "#f2473f";
    context.strokeStyle = "#ee4b43";
    context.lineWidth = 3;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    const points = state.laserTrack.points.map(point => ({ x: point.x * canvas.clientWidth, y: point.y * canvas.clientHeight }));
    context.moveTo(points[0].x, points[0].y);
    if (points.length === 2) context.lineTo(points[1].x, points[1].y);
    else for (let index = 1; index < points.length - 1; index += 1) {
      const midpoint = { x: (points[index].x + points[index + 1].x) / 2, y: (points[index].y + points[index + 1].y) / 2 };
      context.quadraticCurveTo(points[index].x, points[index].y, midpoint.x, midpoint.y);
    }
    if (points.length > 2) context.lineTo(points.at(-1).x, points.at(-1).y);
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
  page.history.past.push({ strokes: structuredClone(page.strokes || []), images: structuredClone(page.images || []) });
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

function distanceToStrokeSegment(point, start, end, width, height) {
  const px = point.x * width, py = point.y * height;
  const ax = start.x * width, ay = start.y * height;
  const bx = end.x * width, by = end.y * height;
  const dx = bx - ax, dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const ratio = lengthSquared ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared)) : 0;
  return Math.hypot(px - (ax + ratio * dx), py - (ay + ratio * dy));
}

function nearestStrokeIndex(page, point, canvas, threshold = 18, matches = () => true) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  let bestIndex = -1;
  let bestDistance = threshold;
  page.strokes.forEach((stroke, index) => {
    if (!matches(stroke)) return;
    for (let pointIndex = 0; pointIndex < stroke.points.length; pointIndex += 1) {
      const start = stroke.points[pointIndex];
      const end = stroke.points[pointIndex + 1] || start;
      const distance = distanceToStrokeSegment(point, start, end, width, height);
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
  if (state.eraseMode === "highlighter") {
    const index = nearestStrokeIndex(page, point, canvas, 23, stroke => stroke.tool === "highlighter");
    if (index >= 0) {
      const [removed] = page.strokes.splice(index, 1);
      state.selection.delete(removed.id);
      drawPage(page, canvas.closest(".page-shell"));
      updateThumbnailForPage(page);
    }
    return;
  }
  if (state.eraseMode === "stroke") {
    const index = nearestStrokeIndex(page, point, canvas, 23);
    if (index >= 0) {
      const [removed] = page.strokes.splice(index, 1);
      state.selection.delete(removed.id);
      drawPage(page, canvas.closest(".page-shell"));
      updateThumbnailForPage(page);
    }
  } else {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const radius = Math.max(12, currentSize * 3);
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
  const dimension = Math.max(boxWidth, boxHeight);
  const closed = screenDistance(first, last, width, height) < dimension * 0.24;
  if (!closed) return null;
  const corners = [];
  for (let index = 3; index < points.length - 3; index += 1) {
    const before = points[index - 3], current = points[index], after = points[index + 3];
    const firstVector = { x: (current.x - before.x) * width, y: (current.y - before.y) * height };
    const secondVector = { x: (after.x - current.x) * width, y: (after.y - current.y) * height };
    const firstLength = Math.hypot(firstVector.x, firstVector.y);
    const secondLength = Math.hypot(secondVector.x, secondVector.y);
    if (!firstLength || !secondLength) continue;
    const cosine = Math.max(-1, Math.min(1, (firstVector.x * secondVector.x + firstVector.y * secondVector.y) / (firstLength * secondLength)));
    if (Math.acos(cosine) < 0.78) continue;
    const lastCorner = corners[corners.length - 1];
    if (!lastCorner || screenDistance(current, lastCorner, width, height) > dimension * 0.18) corners.push(current);
  }
  const ratio = boxWidth / Math.max(1, boxHeight);
  if (corners.length >= 5 || corners.length === 0) {
    return Array.from({ length: 49 }, (_, index) => {
      const angle = index / 48 * Math.PI * 2;
      return { x: (left + right) / 2 + Math.cos(angle) * (right - left) / 2, y: (top + bottom) / 2 + Math.sin(angle) * (bottom - top) / 2, p: 0.5, t: Date.now() };
    });
  }
  if (corners.length === 3 && ratio > 0.35 && ratio < 2.8) {
    const vertices = corners.map(point => ({ ...point, p: 0.5, t: Date.now() }));
    return [...vertices, vertices[0]];
  }
  return [
    { x: left, y: top, p: 0.5, t: Date.now() }, { x: right, y: top, p: 0.5, t: Date.now() },
    { x: right, y: bottom, p: 0.5, t: Date.now() }, { x: left, y: bottom, p: 0.5, t: Date.now() },
    { x: left, y: top, p: 0.5, t: Date.now() },
  ];
}

function eventPointPressure(event, previous, pressureSensitive = state.pressureSensitivity) {
  if (event.pointerType === "pen") {
    if (!pressureSensitive) return 0.5;
    const rawPressure = Math.max(0.08, Math.min(1, event.pressure || 0.08));
    return Math.pow(rawPressure, 0.7);
  }
  if (event.pressure > 0.04) return Math.max(0.08, event.pressure);
  if (!previous) return 0.48;
  const distance = Math.hypot(event.clientX - previous.clientX, event.clientY - previous.clientY);
  const elapsed = Math.max(1, Date.now() - previous.time);
  const speed = distance / elapsed;
  return Math.max(0.18, Math.min(0.78, 0.75 - speed * 0.12));
}

function clearPenNavTimer() {
  clearTimeout(state.penNavTimer);
  state.penNavTimer = 0;
}

function positionPenNavControls(clientX, clientY) {
  state.penNavAnchor = { x: clientX, y: clientY };
  elements.penNavRing.style.left = `${clientX}px`;
  elements.penNavRing.style.top = `${clientY}px`;
  elements.penZoomControls.hidden = false;
  const width = elements.penZoomControls.offsetWidth;
  const height = elements.penZoomControls.offsetHeight;
  const margin = 10;
  const gap = 18;
  let left = clientX + gap;
  let top = clientY + gap;
  if (left + width > window.innerWidth - margin) left = clientX - width - gap;
  if (top + height > window.innerHeight - margin) top = clientY - height - gap;
  elements.penZoomControls.style.left = `${Math.max(margin, Math.min(window.innerWidth - width - margin, left))}px`;
  elements.penZoomControls.style.top = `${Math.max(margin, Math.min(window.innerHeight - height - margin, top))}px`;
}

function schedulePenControlsHide() {
  clearTimeout(state.penControlsHideTimer);
  state.penControlsHideTimer = setTimeout(() => {
    state.penControlsHideTimer = 0;
    if (state.isPenNavMode) return;
    elements.penZoomControls.hidden = true;
    elements.penNavRing.hidden = true;
  }, 2500);
}

function activatePenNavMode(pointerId) {
  const gesture = state.gesture;
  if (!gesture || gesture.pointerId !== pointerId || gesture.kind !== "stroke" || !gesture.penNavPending) return;
  if (Math.hypot(gesture.currentClientX - gesture.startClientX, gesture.currentClientY - gesture.startClientY) > 6) {
    gesture.penNavPending = false;
    clearPenNavTimer();
    return;
  }
  const page = state.document?.pages.find(item => item.id === gesture.pageId);
  if (!page) return;
  clearPenNavTimer();
  page.history.past.pop();
  gesture.kind = "pen-nav";
  gesture.penNavPending = false;
  gesture.navStartX = gesture.currentClientX;
  gesture.navStartY = gesture.currentClientY;
  gesture.navStartPanX = state.panX;
  gesture.navStartPanY = state.panY;
  state.isPenNavMode = true;
  elements.penNavRing.hidden = false;
  positionPenNavControls(gesture.currentClientX, gesture.currentClientY);
  updateHistoryButtons();
  redrawPage(page.id);
}

function startGesture(event, canvas) {
  const isTouch = event.pointerType === "touch";
  if (isTouch && state.touchLock) { event.preventDefault(); return; }
  if ((isTouch && !state.fingerDraw) || (event.pointerType === "mouse" && state.tool !== "laser")) return;
  const page = state.document?.pages.find(item => item.id === canvas.dataset.pageId);
  if (!page) return;
  stopPanAnimation();
  const point = pointFromEvent(event, canvas);
  setActivePage(page.id, Number(canvas.closest(".page-shell").dataset.pageIndex));
  if (state.tool === "snapshot") {
    event.preventDefault();
    if (state.snapshotClipboard && page.kind === "blank") {
      addSnapshotToPage(page, point);
      return;
    }
    if (page.kind !== "pdf") {
      showToast("افتح صفحة PDF لقص لقطة، أو صفحة ملاحظات للصقها.");
      return;
    }
    state.gesture = { pointerId: event.pointerId, pageId: page.id, kind: "snapshot", canvas, points: [point] };
    canvas.setPointerCapture(event.pointerId);
    drawPage(page, canvas.closest(".page-shell"));
    return;
  }
  if (state.tool === "laser") {
    event.preventDefault();
    cancelAnimationFrame(state.laserFrame);
    state.laserTrack = { pageId: page.id, points: [point], expiresAt: 0 };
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
  const pressureSensitive = event.pointerType === "pen" && state.pressureSensitivity;
  const pressure = eventPointPressure(event, null, pressureSensitive);
  const penNavPending = state.tool === "pen" && event.pointerType === "pen";
  state.gesture = {
    pointerId: event.pointerId,
    pageId: page.id,
    kind: "stroke",
    canvas,
    penNavPending,
    startClientX: event.clientX,
    startClientY: event.clientY,
    currentClientX: event.clientX,
    currentClientY: event.clientY,
    drawnDistance: 0,
    startTime: Date.now(),
    lastShapePoint: point,
    lastMoveTime: Date.now(),
    previous: { clientX: event.clientX, clientY: event.clientY, time: Date.now() },
    stroke: { id: makeId(), tool: state.tool, color: currentColor, size: currentSize, pressureSensitive, points: [{ ...point, p: pressure }] },
  };
  state.selection.clear();
  elements.selectionActions.hidden = true;
  canvas.setPointerCapture(event.pointerId);
  drawPage(page, canvas.closest(".page-shell"));
  if (penNavPending) {
    state.penNavTimer = setTimeout(() => {
      state.penNavTimer = 0;
      activatePenNavMode(event.pointerId);
    }, 400);
  }
}

function moveGesture(event, canvas) {
  const gesture = state.gesture;
  if (!gesture || gesture.pointerId !== event.pointerId || gesture.pageId !== canvas.dataset.pageId) return;
  const page = state.document?.pages.find(item => item.id === gesture.pageId);
  if (!page) return;
  if (gesture.kind === "pen-nav") {
    event.preventDefault();
    setPagePan(
      gesture.navStartPanX + event.clientX - gesture.navStartX,
      gesture.navStartPanY + event.clientY - gesture.navStartY,
    );
    positionPenNavControls(event.clientX, event.clientY);
    return;
  }
  if (gesture.kind === "stroke") {
    gesture.currentClientX = event.clientX;
    gesture.currentClientY = event.clientY;
    gesture.drawnDistance += Math.hypot(event.clientX - gesture.previous.clientX, event.clientY - gesture.previous.clientY);
    if (gesture.penNavPending && Math.hypot(event.clientX - gesture.startClientX, event.clientY - gesture.startClientY) > 6) {
      gesture.penNavPending = false;
      clearPenNavTimer();
    }
  }
  const point = pointFromEvent(event, canvas);
  if (gesture.kind === "laser") {
    event.preventDefault();
    state.laserTrack.points.push(point);
    redrawPage(page.id);
    return;
  }
  if (gesture.kind === "snapshot") {
    event.preventDefault();
    gesture.points.push(point);
    drawPage(page, canvas.closest(".page-shell"));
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
    const pressure = eventPointPressure(event, gesture.previous, gesture.stroke.pressureSensitive);
    gesture.stroke.points.push({ ...point, p: pressure });
    if (screenDistance(point, gesture.lastShapePoint, canvas.clientWidth, canvas.clientHeight) > 0.008) {
      gesture.lastShapePoint = point;
      gesture.lastMoveTime = Date.now();
    }
    gesture.previous = { clientX: event.clientX, clientY: event.clientY, time: Date.now() };
    drawPage(page, canvas.closest(".page-shell"));
  }
}

function endGesture(event) {
  const gesture = state.gesture;
  if (!gesture || gesture.pointerId !== event.pointerId) return;
  clearPenNavTimer();
  const page = state.document?.pages.find(item => item.id === gesture.pageId);
  if (!page) {
    state.gesture = null;
    state.isPenNavMode = false;
    elements.penNavRing.hidden = true;
    return;
  }
  const shell = $(`.page-shell[data-page-id="${page.id}"]`, elements.pages);
  if (gesture.kind === "stroke") {
    const duration = Date.now() - gesture.lastMoveTime;
    const shapedPoints = gesture.drawnDistance > 20 && duration >= 450
      ? makeShapePoints(gesture.stroke.points, gesture.canvas.clientWidth, gesture.canvas.clientHeight)
      : null;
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
  } else if (gesture.kind === "snapshot") {
    captureSnapshot(page, gesture);
  } else if (gesture.kind === "laser") {
    state.laserTrack.expiresAt = Date.now() + 1800;
    animateLaser(page.id);
  } else if (gesture.kind === "pen-nav") {
    state.isPenNavMode = false;
    elements.penNavRing.hidden = true;
    schedulePenControlsHide();
  }
  state.gesture = null;
  if (shell) drawPage(page, shell);
  updateHistoryButtons();
}

function cancelGesture(event) {
  if (state.gesture?.pointerId !== event.pointerId) return;
  clearPenNavTimer();
  const gesture = state.gesture;
  const page = state.document?.pages.find(item => item.id === gesture.pageId);
  if (gesture.kind === "stroke") {
    if (page) page.history.past.pop();
  } else if (gesture.kind === "eraser" || gesture.kind === "move") {
    const previous = page?.history?.past.pop();
    if (previous && page) {
      page.strokes = structuredClone(previous.strokes || []);
      page.images = structuredClone(previous.images || []);
    }
  } else if (gesture.kind === "laser") {
    state.laserTrack = null;
    cancelAnimationFrame(state.laserFrame);
    state.laserFrame = 0;
  } else if (gesture.kind === "pen-nav") {
    state.isPenNavMode = false;
    elements.penNavRing.hidden = true;
    elements.penZoomControls.hidden = true;
    clearTimeout(state.penControlsHideTimer);
    state.penControlsHideTimer = 0;
  }
  state.gesture = null;
  if (page) redrawPage(page.id);
  updateHistoryButtons();
}

function animateLaser(pageId) {
  cancelAnimationFrame(state.laserFrame);
  const frame = () => {
    if (!state.laserTrack || state.laserTrack.pageId !== pageId) { state.laserFrame = 0; return; }
    if (Date.now() >= state.laserTrack.expiresAt) {
      state.laserTrack = null;
      state.laserFrame = 0;
      redrawPage(pageId);
      return;
    }
    redrawPage(pageId);
    state.laserFrame = requestAnimationFrame(frame);
  };
  state.laserFrame = requestAnimationFrame(frame);
}

function captureSnapshot(page, gesture) {
  const first = gesture.points[0];
  const last = gesture.points.at(-1);
  const left = Math.min(first.x, last.x);
  const top = Math.min(first.y, last.y);
  const right = Math.max(first.x, last.x);
  const bottom = Math.max(first.y, last.y);
  const sourceCanvas = $(`.page-pdf-canvas`, gesture.canvas.closest(".page-shell"));
  const inkCanvas = gesture.canvas;
  if (!sourceCanvas) {
    showToast("تعذر الوصول إلى صورة صفحة PDF.");
    return;
  }
  const pixelLeft = Math.round(left * sourceCanvas.width);
  const pixelTop = Math.round(top * sourceCanvas.height);
  const pixelWidth = Math.round((right - left) * sourceCanvas.width);
  const pixelHeight = Math.round((bottom - top) * sourceCanvas.height);
  if (pixelWidth < 8 || pixelHeight < 8) {
    showToast("حدّد مساحة أكبر لالتقاط اللقطة.");
    return;
  }
  const crop = document.createElement("canvas");
  crop.width = pixelWidth;
  crop.height = pixelHeight;
  const context = crop.getContext("2d");
  context.drawImage(sourceCanvas, pixelLeft, pixelTop, pixelWidth, pixelHeight, 0, 0, pixelWidth, pixelHeight);
  context.drawImage(inkCanvas, pixelLeft, pixelTop, pixelWidth, pixelHeight, 0, 0, pixelWidth, pixelHeight);
  state.snapshotClipboard = {
    dataUrl: crop.toDataURL("image/png"),
    aspectRatio: pixelWidth / pixelHeight,
  };
  elements.snapshotButton.classList.add("has-snapshot");
  setTooltip(elements.snapshotButton, "تم نسخ اللقطة — افتح صفحة ملاحظات وانقر للصق");
  showToast("تم قص اللقطة. افتح صفحة ملاحظات وانقر للصقها.");
}

function addSnapshotToPage(page, point) {
  const clipboard = state.snapshotClipboard;
  if (!clipboard) return;
  const shell = $(`.page-shell[data-page-id="${page.id}"]`, elements.pages);
  if (!shell) return;
  const width = Math.min(0.42, 0.92 * clipboard.aspectRatio / 0.707);
  const height = width * (0.707 / clipboard.aspectRatio);
  pushHistory(page);
  page.images ||= [];
  page.images.push({
    id: makeId(),
    dataUrl: clipboard.dataUrl,
    x: Math.max(0, Math.min(1 - width, point.x - width / 2)),
    y: Math.max(0, Math.min(1 - height, point.y - height / 2)),
    width,
    height,
  });
  drawPage(page, shell);
  updateThumbnailForPage(page);
  scheduleSave();
}

function undoRedo(direction) {
  const page = currentPage();
  if (!page) return;
  page.history ||= { past: [], future: [] };
  const from = direction === "undo" ? page.history.past : page.history.future;
  const to = direction === "undo" ? page.history.future : page.history.past;
  if (!from.length) return;
  to.push({ strokes: structuredClone(page.strokes || []), images: structuredClone(page.images || []) });
  const snapshot = from.pop();
  if (Array.isArray(snapshot)) {
    page.strokes = snapshot;
    page.images ||= [];
  } else {
    page.strokes = snapshot.strokes || [];
    page.images = snapshot.images || [];
  }
  state.selection.clear();
  elements.selectionActions.hidden = true;
  redrawPage(page.id);
  updateThumbnailForPage(page);
  updateHistoryButtons();
  scheduleSave();
}

function setTool(tool) {
  state.tool = tool;
  $$(".tool-button[data-tool]").forEach(button => {
    const selected = button.dataset.tool === tool;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  elements.eraserMenu.hidden = tool !== "eraser";
  elements.eraserMode.hidden = tool !== "eraser";
  elements.eraserOptions.hidden = true;
  elements.eraserMode.setAttribute("aria-expanded", "false");
  updateEraserModeButton();
}

function autoInkColor() {
  return document.documentElement.dataset.theme === "dark" ? "#f2f0e8" : "#202b28";
}

function setColor(color, source = "custom") {
  const normalized = String(color).toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(normalized)) return;
  currentColor = normalized;
  activeColorSource = source;
  $$(".color-swatch").forEach(swatch => {
    const active = swatch.dataset.color === source;
    swatch.classList.toggle("active", active);
    swatch.setAttribute("aria-pressed", String(active));
  });
  const customColor = $("#customColor");
  customColor.value = normalized;
  customColor.parentElement.classList.toggle("active", source === "custom");
}

function setSize(size) {
  const normalized = Number(size);
  if (![4, 8, 14].includes(normalized)) return;
  currentSize = normalized;
  $$(".size-button").forEach(button => {
    const active = Number(button.dataset.size) === normalized;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function updateEraserModeButton() {
  const labels = { stroke: "خط كامل", partial: "جزئي", highlighter: "التظليل فقط" };
  const mode = labels[state.eraseMode] || labels.stroke;
  elements.eraserMode.setAttribute("aria-label", `نمط الممحاة: ${mode}`);
  setTooltip(elements.eraserMode, `الممحاة: ${mode} — اضغط للتبديل`);
  $$("[data-eraser-mode]", elements.eraserOptions).forEach(button => {
    const active = button.dataset.eraserMode === state.eraseMode;
    button.setAttribute("aria-checked", String(active));
  });
}

function renderTimer() {
  const timer = state.timer;
  if (timer.running) timer.remaining = Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000));
  const minutes = Math.floor(timer.remaining / 60).toString().padStart(2, "0");
  const seconds = (timer.remaining % 60).toString().padStart(2, "0");
  elements.timerDisplay.textContent = `${minutes}:${seconds}`;
  elements.timerMode.textContent = timer.mode === "study" ? "مذاكرة" : "استراحة";
  elements.timerStart.setAttribute("aria-label", timer.running ? "إيقاف مؤقت" : "بدء المؤقت");
  $("use", elements.timerStart).setAttribute("href", timer.running ? "#icon-pause" : "#icon-play");
  elements.studyTimer.classList.toggle("running", timer.running);
}

function timerTick() {
  renderTimer();
  if (state.timer.remaining > 0) return;
  state.timer.mode = state.timer.mode === "study" ? "break" : "study";
  state.timer.remaining = state.timer.mode === "study" ? 25 * 60 : 5 * 60;
  state.timer.endsAt = Date.now() + state.timer.remaining * 1000;
  showToast(state.timer.mode === "break" ? "انتهت جلسة المذاكرة؛ حان وقت الاستراحة." : "انتهت الاستراحة؛ لنبدأ جلسة جديدة.");
  renderTimer();
}

function toggleTimer() {
  const timer = state.timer;
  if (timer.running) {
    timer.remaining = Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000));
    timer.running = false;
    clearInterval(timer.interval);
  } else {
    timer.endsAt = Date.now() + timer.remaining * 1000;
    timer.running = true;
    clearInterval(timer.interval);
    timer.interval = setInterval(timerTick, 250);
  }
  renderTimer();
}

function resetTimer() {
  const timer = state.timer;
  timer.running = false;
  clearInterval(timer.interval);
  timer.mode = "study";
  timer.remaining = 25 * 60;
  timer.endsAt = 0;
  renderTimer();
}

function setDockSide(side) {
  state.dockSide = side === "right" ? "right" : "left";
  elements.reader.classList.toggle("dock-left", state.dockSide === "left");
  elements.reader.classList.toggle("dock-right", state.dockSide === "right");
  const nextSide = state.dockSide === "left" ? "اليمين" : "اليسار";
  elements.dockSideButton.setAttribute("aria-label", `نقل الشريط إلى ${nextSide}`);
  setTooltip(elements.dockSideButton, `نقل الشريط إلى ${nextSide}`);
  localStorage.setItem("nexora-dock-side", state.dockSide);
}

async function returnToLibrary() {
  stopPanAnimation();
  if (state.gesture) cancelGesture({ pointerId: state.gesture.pointerId });
  clearPenNavTimer();
  clearTimeout(state.penControlsHideTimer);
  state.penControlsHideTimer = 0;
  state.isPenNavMode = false;
  elements.penNavRing.hidden = true;
  elements.penZoomControls.hidden = true;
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
  state.snapshotCache.clear();
  await reloadLibrary();
  setLibraryVisible();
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
    selected.forEach(stroke => { stroke.color = currentColor; });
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
  if (!shell) return;
  stopPanAnimation();
  const pageRect = elements.pages.getBoundingClientRect();
  const shellRect = shell.getBoundingClientRect();
  const shellOffsetY = (shellRect.top - pageRect.top) / state.zoom;
  const startPanX = state.panX;
  const startPanY = state.panY;
  const targetPanY = 16 - shellOffsetY * state.zoom;
  const startedAt = performance.now();
  const duration = 240;
  const animate = now => {
    const progress = Math.min(1, (now - startedAt) / duration);
    const eased = 1 - (1 - progress) ** 3;
    setPagePan(startPanX, startPanY + (targetPanY - startPanY) * eased);
    if (progress < 1) state.panAnimationFrame = requestAnimationFrame(animate);
    else state.panAnimationFrame = 0;
  };
  state.panAnimationFrame = requestAnimationFrame(animate);
}

async function addBlankPage(style) {
  const page = { id: makeId(), kind: "blank", style, strokes: [], images: [], history: { past: [], future: [] }, bookmarked: false };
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
  if (page.kind === "blank" && ["lined", "lined-ar", "lined-en", "cornell"].includes(page.style)) {
    for (let y = 50; y < pdfHeight; y += 26) pdfPage.drawLine({ start: { x: 0, y: pdfHeight - y }, end: { x: pdfWidth, y: pdfHeight - y }, thickness: 0.45, color: PDFLib.rgb(0.86, 0.9, 0.87) });
    if (page.style === "lined-ar" || page.style === "lined") {
      pdfPage.drawLine({ start: { x: pdfWidth - 52, y: 0 }, end: { x: pdfWidth - 52, y: pdfHeight }, thickness: 0.7, color: PDFLib.rgb(0.84, 0.64, 0.6) });
    } else if (page.style === "lined-en") {
      pdfPage.drawLine({ start: { x: 52, y: 0 }, end: { x: 52, y: pdfHeight }, thickness: 0.7, color: PDFLib.rgb(0.84, 0.64, 0.6) });
    } else if (page.style === "cornell") {
      pdfPage.drawLine({ start: { x: pdfWidth * 0.28, y: 0 }, end: { x: pdfWidth * 0.28, y: pdfHeight * 0.78 }, thickness: 0.7, color: PDFLib.rgb(0.65, 0.73, 0.68) });
      pdfPage.drawLine({ start: { x: 0, y: pdfHeight * 0.22 }, end: { x: pdfWidth, y: pdfHeight * 0.22 }, thickness: 0.7, color: PDFLib.rgb(0.65, 0.73, 0.68) });
    }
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

function dataUrlBytes(dataUrl) {
  const encoded = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const binary = atob(encoded);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function exportPdf(scope = "all") {
  if (!state.document) return;
  const button = $("#exportButton");
  button.disabled = true;
  button.classList.add("exporting");
  button.setAttribute("aria-label", "جارٍ تصدير PDF");
  setTooltip(button, "جارٍ التصدير");
  try {
    const pages = scope === "annotated"
      ? state.document.pages.filter(page => (page.strokes?.length || page.images?.length || page.bookmarked))
      : state.document.pages;
    if (!pages.length) {
      showToast("لا توجد صفحات معلّمة أو محفوظة كعلامة مرجعية للتصدير.");
      return;
    }
    const output = await PDFLib.PDFDocument.create();
    const source = state.pdf ? await PDFLib.PDFDocument.load(await state.document.blob.arrayBuffer()) : null;
    for (const [index, page] of pages.entries()) {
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
      for (const snapshot of page.images || []) {
        const embedded = await output.embedPng(dataUrlBytes(snapshot.dataUrl));
        outputPage.drawImage(embedded, {
          x: snapshot.x * width,
          y: height - (snapshot.y + snapshot.height) * height,
          width: snapshot.width * width,
          height: snapshot.height * height,
        });
      }
      if (index % 10 === 9) await new Promise(resolve => setTimeout(resolve, 0));
    }
    const bytes = await output.save();
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${state.document.title || "NEXORA-Notes"}${scope === "annotated" ? "-annotated" : ""}.pdf`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    showToast(scope === "annotated" ? "تم تصدير الصفحات المعلّمة فقط." : "تم تصدير نسخة PDF مع الملاحظات.");
  } catch (error) {
    showToast(`تعذر تصدير الملف: ${safeErrorMessage(error)}`);
  } finally {
    button.disabled = false;
    button.classList.remove("exporting");
    button.setAttribute("aria-label", "تصدير PDF");
    setTooltip(button, "تصدير PDF");
  }
}

function setTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("nexora-theme", next);
  if (activeColorSource === "auto") setColor(autoInkColor(), "auto");
}

function touchDistance(first, second) {
  return Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
}

function captureTouchPointer(pointerId) {
  if (elements.pagesViewport.hasPointerCapture(pointerId)) return;
  elements.pagesViewport.setPointerCapture(pointerId);
}

function handleViewportPointerDown(event) {
  if (event.pointerType !== "touch") return;
  event.preventDefault();
  if (state.touchLock || state.isPenNavMode) return;
  stopPanAnimation();
  state.touchPoints.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });
  if (state.touchPoints.size === 1) {
    state.pinch = null;
    if (state.fingerDraw) return;
    state.touchPan = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      panX: state.panX,
      panY: state.panY,
    };
    captureTouchPointer(event.pointerId);
    return;
  }
  const activeGesture = state.gesture;
  if (activeGesture && state.touchPoints.has(activeGesture.pointerId)) cancelGesture({ pointerId: activeGesture.pointerId });
  const points = [...state.touchPoints.values()];
  state.pinch = { distance: Math.max(1, touchDistance(points[0], points[1])), zoom: state.zoom };
  state.touchPan = null;
  for (const pointerId of state.touchPoints.keys()) captureTouchPointer(pointerId);
}

function handleViewportPointerMove(event) {
  if (event.pointerType !== "touch" || !state.touchPoints.has(event.pointerId)) return;
  event.preventDefault();
  if (state.touchLock || state.isPenNavMode) return;
  const point = { clientX: event.clientX, clientY: event.clientY };
  state.touchPoints.set(event.pointerId, point);
  if (state.touchPoints.size >= 2 && state.pinch) {
    const points = [...state.touchPoints.values()];
    const distance = Math.max(1, touchDistance(points[0], points[1]));
    const centerX = (points[0].clientX + points[1].clientX) / 2;
    const centerY = (points[0].clientY + points[1].clientY) / 2;
    changeZoom(state.pinch.zoom * distance / state.pinch.distance, centerX, centerY);
    return;
  }
  if (state.fingerDraw && state.gesture?.pointerId === event.pointerId) return;
  if (state.touchPan?.pointerId === event.pointerId) {
    setPagePan(
      state.touchPan.panX + point.clientX - state.touchPan.clientX,
      state.touchPan.panY + point.clientY - state.touchPan.clientY,
    );
  }
}

function handleViewportPointerEnd(event) {
  if (event.pointerType !== "touch" || !state.touchPoints.has(event.pointerId)) return;
  state.touchPoints.delete(event.pointerId);
  if (state.touchPoints.size >= 2) {
    const points = [...state.touchPoints.values()];
    state.pinch = { distance: Math.max(1, touchDistance(points[0], points[1])), zoom: state.zoom };
    return;
  }
  state.pinch = null;
  const remaining = [...state.touchPoints.entries()][0];
  if (remaining) {
    state.touchPan = {
      pointerId: remaining[0],
      clientX: remaining[1].clientX,
      clientY: remaining[1].clientY,
      panX: state.panX,
      panY: state.panY,
    };
  } else {
    state.touchPan = null;
  }
}

function attachEvents() {
  $$("[data-tooltip]", elements.toolbar).forEach(element => { element.title = element.dataset.tooltip; });
  document.body.append(elements.eraserOptions);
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
  $("#backButton").addEventListener("click", returnToLibrary);
  $("#dockLibraryButton").addEventListener("click", returnToLibrary);
  $("#insertPageButton").addEventListener("click", () => elements.pageDialog.showModal());
  $$(".paper-option").forEach(button => button.addEventListener("click", () => addBlankPage(button.dataset.pageStyle)));
  $("#exportButton").addEventListener("click", () => {
    const marked = state.document?.pages.filter(page => page.strokes?.length || page.images?.length || page.bookmarked).length || 0;
    elements.annotatedPageCount.textContent = `${marked} من ${state.document?.pages.length || 0} صفحة · ملاحظات أو علامات مرجعية`;
    elements.exportDialog.showModal();
  });
  $("#closeExportDialog").addEventListener("click", () => elements.exportDialog.close());
  $("#exportAllButton").addEventListener("click", () => { elements.exportDialog.close(); exportPdf("all"); });
  $("#exportAnnotatedButton").addEventListener("click", () => { elements.exportDialog.close(); exportPdf("annotated"); });
  $("#themeButton").addEventListener("click", setTheme);
  $("#focusButton").addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch (error) {
      showToast(`تعذر تفعيل ملء الشاشة: ${safeErrorMessage(error)}`);
    }
  });
  $("#closeRailButton").addEventListener("click", () => {
    elements.rail.classList.toggle("collapsed");
    elements.reader.classList.toggle("rail-collapsed", elements.rail.classList.contains("collapsed"));
  });
  $("#hintCloseButton").addEventListener("click", () => $("#readerHint").classList.add("dismissed"));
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
  elements.pagesViewport.addEventListener("pointerdown", handleViewportPointerDown, { capture: true });
  elements.pagesViewport.addEventListener("pointermove", handleViewportPointerMove, { capture: true });
  elements.pagesViewport.addEventListener("pointerup", handleViewportPointerEnd, { capture: true });
  elements.pagesViewport.addEventListener("pointercancel", handleViewportPointerEnd, { capture: true });
  elements.pagesViewport.addEventListener("lostpointercapture", handleViewportPointerEnd, { capture: true });
  elements.zoomObserver = new ResizeObserver(updateZoomSurface);
  elements.zoomObserver.observe(elements.pages);
  elements.zoomOut.addEventListener("click", () => changeZoom(state.zoom - 0.1));
  elements.zoomIn.addEventListener("click", () => changeZoom(state.zoom + 0.1));
  elements.zoomReset.addEventListener("click", resetPageView);
  elements.penZoomIn.addEventListener("click", () => {
    changeZoom(state.zoom + 0.1, state.penNavAnchor?.x, state.penNavAnchor?.y);
    schedulePenControlsHide();
  });
  elements.penZoomOut.addEventListener("click", () => {
    changeZoom(state.zoom - 0.1, state.penNavAnchor?.x, state.penNavAnchor?.y);
    schedulePenControlsHide();
  });
  elements.penZoomReset.addEventListener("click", () => {
    resetPageView();
    schedulePenControlsHide();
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
  $$(".color-swatch").forEach(button => button.addEventListener("click", () => {
    setColor(button.dataset.color === "auto" ? autoInkColor() : button.dataset.color, button.dataset.color);
  }));
  $("#customColor").addEventListener("input", event => setColor(event.target.value));
  $$(".size-button").forEach(button => button.addEventListener("click", () => setSize(button.dataset.size)));
  elements.eraserMode.addEventListener("click", () => {
    elements.eraserOptions.hidden = !elements.eraserOptions.hidden;
    elements.eraserMode.setAttribute("aria-expanded", String(!elements.eraserOptions.hidden));
    if (!elements.eraserOptions.hidden) {
      const bounds = elements.eraserMode.getBoundingClientRect();
      elements.eraserOptions.style.top = `${Math.max(8, Math.min(window.innerHeight - elements.eraserOptions.offsetHeight - 8, bounds.top))}px`;
      if (state.dockSide === "right") {
        elements.eraserOptions.style.left = "auto";
        elements.eraserOptions.style.right = `${Math.max(8, window.innerWidth - bounds.left + 8)}px`;
      } else {
        elements.eraserOptions.style.right = "auto";
        elements.eraserOptions.style.left = `${Math.max(8, Math.min(window.innerWidth - elements.eraserOptions.offsetWidth - 8, bounds.right + 8))}px`;
      }
    }
  });
  elements.eraserOptions.addEventListener("click", event => {
    const option = event.target.closest("[data-eraser-mode]");
    if (!option) return;
    state.eraseMode = option.dataset.eraserMode;
    elements.eraserOptions.hidden = true;
    elements.eraserMode.setAttribute("aria-expanded", "false");
    updateEraserModeButton();
    showToast(state.eraseMode === "highlighter" ? "الممحاة ستحذف التظليل فقط." : state.eraseMode === "stroke" ? "الممحاة ستحذف الخط كاملاً." : "الممحاة ستحذف أجزاء الخطوط.");
  });
  document.addEventListener("pointerdown", event => {
    if (!elements.eraserMenu.contains(event.target) && !elements.eraserOptions.contains(event.target)) {
      elements.eraserOptions.hidden = true;
      elements.eraserMode.setAttribute("aria-expanded", "false");
    }
  });
  elements.dockSideButton.addEventListener("click", () => setDockSide(state.dockSide === "left" ? "right" : "left"));
  elements.fingerButton.addEventListener("click", () => {
    state.fingerDraw = !state.fingerDraw;
    elements.fingerButton.setAttribute("aria-pressed", String(state.fingerDraw));
    elements.reader.classList.toggle("finger-draw", state.fingerDraw);
    showToast(state.fingerDraw ? "الرسم بالإصبع مفعّل؛ اللمس لن يمرّر الصفحة." : "اللمس للتنقّل، والقلم للكتابة.");
  });
  elements.pressureButton.addEventListener("click", () => {
    state.pressureSensitivity = !state.pressureSensitivity;
    elements.pressureButton.setAttribute("aria-pressed", String(state.pressureSensitivity));
    const label = state.pressureSensitivity ? "إيقاف حساسية ضغط القلم" : "تفعيل حساسية ضغط القلم";
    elements.pressureButton.setAttribute("aria-label", label);
    setTooltip(elements.pressureButton, `حساسية الضغط: ${state.pressureSensitivity ? "مفعّلة" : "متوقفة"}`);
  });
  elements.touchLockButton.addEventListener("click", () => {
    state.touchLock = !state.touchLock;
    elements.touchLockButton.setAttribute("aria-pressed", String(state.touchLock));
    elements.touchLockButton.setAttribute("aria-label", state.touchLock ? "إلغاء قفل لمس الشاشة" : "قفل لمس الشاشة");
    setTooltip(elements.touchLockButton, state.touchLock ? "قفل اللمس مفعّل — القلم فقط" : "قفل لمس الشاشة");
    elements.pagesViewport.classList.toggle("touch-locked", state.touchLock);
    elements.reader.classList.toggle("touch-locked", state.touchLock);
    showToast(state.touchLock ? "قُفل اللمس؛ القلم فقط يستجيب." : "أُلغي قفل اللمس.");
  });
  elements.timerToggle.addEventListener("click", () => {
    const visible = elements.studyTimer.hidden;
    elements.studyTimer.hidden = !visible;
    elements.timerToggle.setAttribute("aria-pressed", String(visible));
    elements.timerToggle.setAttribute("aria-label", visible ? "إخفاء مؤقت المذاكرة" : "إظهار مؤقت المذاكرة");
  });
  $("#timerStartButton").addEventListener("click", toggleTimer);
  $("#timerResetButton").addEventListener("click", resetTimer);
  $("#timerHideButton").addEventListener("click", () => {
    elements.studyTimer.hidden = true;
    elements.timerToggle.setAttribute("aria-pressed", "false");
    elements.timerToggle.setAttribute("aria-label", "إظهار مؤقت المذاكرة");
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
    updateZoomSurface();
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
    state.dockSide = localStorage.getItem("nexora-dock-side") === "right" ? "right" : "left";
    setColor(autoInkColor(), "auto");
    setSize(currentSize);
    setTool(state.tool);
    renderTimer();
    setDockSide(state.dockSide);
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
