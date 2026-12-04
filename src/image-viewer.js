import { button, element, matching, modal, safeURL } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { originalImageURL, proxiedImageURL, proxyImgurImage } from "./imgur-proxy.js";

const imageSelector =
  ":is(.topic_content, .reply_content, .subtle .markdown_body) img:not(.v2p-emoji-img)";

export function imageMutationRoot(target) {
  return target.matches("img, picture > source") ? (target.closest("picture") ?? target) : null;
}

export function enhanceImages(root, proxy) {
  if (proxy && root.matches?.("picture > source")) root = root.parentElement;
  for (const image of matching(root, imageSelector)) {
    if (proxy) proxyImgurImage(image, proxy);
    if (image.closest("a, button")) continue;
    image.tabIndex = 0;
    image.setAttribute("role", "button");
    image.setAttribute("aria-label", image.alt || t("imagePreview"));
  }
}

function trackDrag(handle, start) {
  let move;
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    move = start(event);
    if (!move) return;
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (handle.hasPointerCapture(event.pointerId)) move?.(event);
  });
  handle.addEventListener("lostpointercapture", () => {
    move = null;
  });
}

function enableViewerControls({ main, root, content, footer }, image) {
  let scale;
  const reset = () => {
    scale = undefined;
    image.style.removeProperty("width");
    image.classList.remove("vx-zoomed");
    content.scrollLeft = content.scrollTop = 0;
  };
  function zoom(factor, x, y) {
    if (fit.disabled || !content.offsetWidth || !content.offsetHeight || !(factor > 0)) return;
    const base = Math.min(
      1,
      content.offsetWidth / image.naturalWidth,
      content.offsetHeight / image.naturalHeight,
    );
    const current = scale ?? base;
    const next = Math.min(current * factor, Math.max(current, 1, base * 4));
    if (factor < 1 && next <= base) {
      if (current > base) reset();
      return;
    }
    if (next === current) return;
    const view = content.getBoundingClientRect();
    const before = image.getBoundingClientRect();
    x ??= view.left + content.clientWidth / 2;
    y ??= view.top + content.clientHeight / 2;
    const pointX = Math.min(1, Math.max(0, (x - before.left) / before.width));
    const pointY = Math.min(1, Math.max(0, (y - before.top) / before.height));
    scale = next;
    image.classList.add("vx-zoomed");
    image.style.width = `${image.naturalWidth * scale}px`;
    const after = image.getBoundingClientRect();
    content.scrollLeft += after.left + after.width * pointX - x;
    content.scrollTop += after.top + after.height * pointY - y;
  }

  const decrease = button(undefined, () => zoom(1 / 1.25));
  const increase = button(undefined, () => zoom(1.25));
  const fit = button(t("imageFit"), reset);
  for (const [control, glyph, label] of [
    [decrease, "zoom-out", "imageZoomOut"],
    [increase, "zoom-in", "imageZoomIn"],
    [fit, "scan", "imageFit"],
  ]) {
    control.title = t(label);
    control.setAttribute("aria-label", control.title);
    control.prepend(icon(glyph));
  }
  const controls = [decrease, increase, fit];
  const setDisabled = (disabled) => controls.forEach((control) => (control.disabled = disabled));
  setDisabled(true);
  image.addEventListener("load", () => setDisabled(!image.naturalWidth || !image.naturalHeight));
  image.addEventListener("error", () => {
    setDisabled(true);
    reset();
  });
  content.tabIndex = 0;
  content.addEventListener(
    "wheel",
    (event) => {
      const { deltaMode, deltaX, deltaY, clientX, clientY } = event;
      if (
        fit.disabled ||
        event.metaKey ||
        event.shiftKey ||
        !deltaY ||
        Math.abs(deltaX) > Math.abs(deltaY)
      )
        return;
      event.preventDefault();
      const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? content.clientHeight : 1);
      zoom(2 ** Math.min(0.5, Math.max(-0.5, -pixels / 360)), clientX, clientY);
    },
    { passive: false },
  );

  // Safari exposes trackpad pinch as a gesture with a cumulative scale.
  let gestureScale = 1;
  content.addEventListener("gesturestart", (event) => {
    if (fit.disabled) return;
    event.preventDefault();
    gestureScale = event.scale;
  });
  content.addEventListener("gesturechange", (event) => {
    if (fit.disabled) return;
    event.preventDefault();
    zoom(event.scale / gestureScale, event.clientX, event.clientY);
    gestureScale = event.scale;
  });

  trackDrag(content, (event) => {
    if (event.target !== image || event.pointerType === "touch" || scale === undefined) return;
    const { clientX, clientY } = event;
    const { scrollLeft, scrollTop } = content;
    return (next) => {
      content.scrollLeft = scrollLeft + clientX - next.clientX;
      content.scrollTop = scrollTop + clientY - next.clientY;
    };
  });

  const grip = element("div", undefined, "vx-image-resize");
  grip.tabIndex = 0;
  grip.setAttribute("role", "group");
  grip.title = t("imageResize");
  grip.setAttribute("aria-label", grip.title);
  grip.append(icon("move-diagonal-2"));
  const resize = (width, height) => {
    main.style.setProperty(
      "--vx-image-width",
      `${Math.min(root.clientWidth, Math.max(280, width))}px`,
    );
    main.style.setProperty(
      "--vx-image-height",
      `${Math.min(root.clientHeight, Math.max(240, height))}px`,
    );
  };
  trackDrag(grip, ({ clientX, clientY }) => {
    const { offsetWidth, offsetHeight } = main;
    // The dialog stays centered, so its corner moves half as far as its size changes.
    return (event) =>
      resize(
        offsetWidth + 2 * (event.clientX - clientX),
        offsetHeight + 2 * (event.clientY - clientY),
      );
  });
  grip.addEventListener("keydown", (event) => {
    const width = { ArrowLeft: -24, ArrowRight: 24 }[event.key] ?? 0;
    const height = { ArrowUp: -24, ArrowDown: 24 }[event.key] ?? 0;
    if (!width && !height) return;
    event.preventDefault();
    resize(main.offsetWidth + width, main.offsetHeight + height);
  });
  footer.append(...controls, grip);
}

function activateImage(event, proxy) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
    return;
  const target = event.target;
  const byKey = event.type === "keydown";
  if (byKey) {
    if (
      event.repeat ||
      !["Enter", " "].includes(event.key) ||
      !target.matches?.('img[role="button"]')
    )
      return;
  } else if (event.button !== 0) return;

  let source = target;
  if (target.matches?.("a[href]") && target.childElementCount === 1 && !target.textContent.trim())
    source = target.querySelector("img");
  if (!source?.matches?.(imageSelector) || source.closest("button")) return;

  const base = source.baseURI;
  const displayed = safeURL(source.currentSrc || source.src, base);
  if (!displayed) return;
  const thumbnail = originalImageURL(displayed, proxy);
  const link = source.closest("a[href]");
  const original = link && safeURL(link.href, base);
  if (link && original !== thumbnail && original !== source.src) {
    if (!original || !/\.(avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(new URL(original).pathname))
      return;
  }

  event.preventDefault();
  event.stopPropagation();
  (link ?? source).focus({ preventScroll: true });
  const viewer = modal(t("imagePreview"), true);
  viewer.root.classList.add("vx-image-viewer");
  const full = original || thumbnail;
  const fullSource = proxiedImageURL(full, proxy);
  const thumbnailSource = proxiedImageURL(thumbnail, proxy);
  if (fullSource !== full || thumbnailSource !== thumbnail) {
    const direct = element("a", t("openOriginalImage"), "normal button");
    direct.href = full;
    direct.target = "_blank";
    direct.rel = "noopener noreferrer";
    viewer.actions.prepend(direct);
  }
  const image = element("img");
  image.alt = source.alt;
  image.draggable = false;
  image.setAttribute("referrerpolicy", "no-referrer");
  image.addEventListener("error", () => {
    if (image.src !== thumbnailSource) image.src = thumbnailSource;
    else {
      const status = element("p", t("imageLoadFailed"));
      status.setAttribute("role", "status");
      image.replaceWith(status);
    }
  });
  viewer.content.append(image);
  enableViewerControls(viewer, image);
  image.src = fullSource;
}

export function installImageViewer(main, proxy) {
  const activate = (event) => activateImage(event, proxy);
  main.addEventListener("click", activate, true);
  main.addEventListener("keydown", activate, true);
}
