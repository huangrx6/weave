(function () {
  const root = document.documentElement;
  const body = document.body;
  const themeKey = "weave-theme";
  const themeToggle = document.getElementById("themeToggle");
  const menuToggle = document.getElementById("menuToggle");
  const sidebarScrim = document.getElementById("sidebarScrim");
  const searchInput = document.getElementById("docsSearch");
  const searchEmpty = document.getElementById("searchEmpty");
  const navItems = Array.from(document.querySelectorAll(".nav-group li[data-search]"));
  const sections = Array.from(document.querySelectorAll(".doc-section[id]"));
  const navLinks = Array.from(document.querySelectorAll('.nav-group li a'));
  const samePageLinks = Array.from(document.querySelectorAll('.nav-group a[href^="#"]'));
  const progress = document.getElementById("readingProgress");
  const backTop = document.getElementById("backTop");

  function applyTheme(theme) {
    root.dataset.theme = theme;
    if (themeToggle) {
      themeToggle.textContent = theme === "dark" ? "◑" : "◐";
      themeToggle.title = theme === "dark" ? "切换到浅色" : "切换到深色";
      themeToggle.setAttribute("aria-label", themeToggle.title);
    }
    try {
      localStorage.setItem(themeKey, theme);
    } catch (_) {
      // Local storage can be unavailable in hardened browser contexts.
    }
  }

  let savedTheme = null;
  try {
    savedTheme = localStorage.getItem(themeKey);
  } catch (_) {
    // Fall back to light when storage is unavailable.
  }
  applyTheme(savedTheme === "dark" ? "dark" : "light");
  themeToggle?.addEventListener("click", () => {
    applyTheme(root.dataset.theme === "dark" ? "light" : "dark");
  });

  // WebKit skips scroll containers without an explicit keyboard stop.
  const scrollers = document.querySelectorAll(".table-wrap, .code-block pre");
  function updateScrollRegion(node) {
    if (node.scrollWidth <= node.clientWidth) {
      node.removeAttribute("tabindex");
      node.removeAttribute("role");
      node.removeAttribute("aria-label");
      return;
    }
    const code = node.closest(".code-block");
    const title = code?.querySelector(".code-head span") || node.querySelector("caption, th");
    node.tabIndex = 0;
    node.setAttribute("role", "region");
    node.setAttribute("aria-label", [code ? "代码" : "表格", title?.textContent.trim(), "可横向滚动"].filter(Boolean).join("，"));
  }
  const scrollObserver = new ResizeObserver(entries => {
    for (const entry of entries) updateScrollRegion(entry.target);
  });
  scrollers.forEach(node => {
    scrollObserver.observe(node);
    node.addEventListener("keydown", event => {
      if (event.target !== node || event.defaultPrevented || event.isComposing || event.altKey ||
          event.ctrlKey || event.metaKey || event.shiftKey || !node.hasAttribute("tabindex")) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      node.scrollLeft += event.key === "ArrowRight" ? 40 : -40;
    });
  });
  document.fonts.ready.then(() => scrollers.forEach(updateScrollRegion));

  const sidebar = document.querySelector(".docs-sidebar");
  const main = document.querySelector(".docs-main");
  const narrow = window.matchMedia("(max-width: 860px)");

  function setSidebar(open) {
    const expanded = narrow.matches && open;
    const restore = sidebar?.contains(document.activeElement) || document.activeElement === sidebarScrim;
    body.classList.toggle("sidebar-open", expanded);
    menuToggle?.setAttribute("aria-expanded", String(expanded));
    if (sidebar) sidebar.inert = narrow.matches && !expanded;
    if (sidebarScrim) sidebarScrim.inert = !expanded;
    if (main) main.inert = expanded;
    if (expanded) {
      if (sidebar) sidebar.scrollTop = 0;
      searchInput?.focus({ preventScroll: true });
    } else if (narrow.matches && restore) menuToggle?.focus({ preventScroll: true });
  }

  setSidebar(false);
  narrow.addEventListener("change", () => setSidebar(false));
  menuToggle?.addEventListener("click", () => setSidebar(!body.classList.contains("sidebar-open")));
  sidebarScrim?.addEventListener("click", () => setSidebar(false));
  document.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape" && body.classList.contains("sidebar-open")) {
      setSidebar(false);
      menuToggle?.focus({ preventScroll: true });
      return;
    }
    const target = event.target;
    const typing = target instanceof HTMLElement
      && (target.matches("input, textarea, select") || target.isContentEditable);
    if (!typing && (event.key === "/" || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k"))) {
      event.preventDefault();
      if (narrow.matches) setSidebar(true);
      else searchInput?.focus();
    }
  });

  function normalize(value) {
    return String(value || "").trim().toLocaleLowerCase("zh-CN");
  }

  searchInput?.addEventListener("input", () => {
    const query = normalize(searchInput.value);
    let visible = 0;
    navItems.forEach((item) => {
      const matched = !query || normalize(item.dataset.search).includes(query);
      item.classList.toggle("is-filtered", !matched);
      if (matched) visible += 1;
    });
    searchEmpty?.classList.toggle("is-visible", visible === 0);
    document.querySelectorAll(".nav-group").forEach((group) => {
      const hasVisibleItem = Array.from(group.querySelectorAll("li[data-search]"))
        .some((item) => !item.classList.contains("is-filtered"));
      group.hidden = !hasVisibleItem;
    });
  });

  function setActive(id) {
    samePageLinks.forEach((link) => {
      link.classList.toggle("is-active", link.getAttribute("href") === `#${id}`);
      if (link.classList.contains("is-active")) {
        link.setAttribute("aria-current", "location");
      } else {
        link.removeAttribute("aria-current");
      }
    });
  }

  const sectionObserver = new IntersectionObserver((entries) => {
    const visible = entries
      .filter((entry) => entry.isIntersecting)
      .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
    if (visible[0]) setActive(visible[0].target.id);
  }, {
    rootMargin: "-15% 0px -68% 0px",
    threshold: [0, 0.2, 0.55],
  });
  sections.forEach((section) => sectionObserver.observe(section));

  function updateScrollUi() {
    const scrollTop = window.scrollY || document.documentElement.scrollTop;
    const scrollable = document.documentElement.scrollHeight - window.innerHeight;
    const percent = scrollable <= 0 ? 0 : Math.min(100, Math.max(0, (scrollTop / scrollable) * 100));
    if (progress) progress.style.setProperty("--reading-progress", `${percent}%`);
    backTop?.classList.toggle("is-visible", scrollTop > 700);
  }
  window.addEventListener("scroll", updateScrollUi, { passive: true });
  window.addEventListener("resize", updateScrollUi);
  updateScrollUi();

  backTop?.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  navLinks.forEach((link) => link.addEventListener("click", () => {
    if (!narrow.matches) return;
    setSidebar(false);
    const href = link.getAttribute("href");
    const section = href?.startsWith("#") && document.getElementById(href.slice(1));
    if (section) {
      section.tabIndex = -1;
      section.focus({ preventScroll: true });
    }
  }));

  document.querySelectorAll(".code-copy").forEach((button) => {
    button.addEventListener("click", async () => {
      const code = button.closest(".code-block")?.querySelector("code")?.textContent || "";
      const original = button.textContent;
      try {
        await navigator.clipboard.writeText(code);
        button.textContent = "已复制";
      } catch (_) {
        const range = document.createRange();
        const selection = window.getSelection();
        const target = button.closest(".code-block")?.querySelector("code");
        if (target && selection) {
          range.selectNodeContents(target);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        button.textContent = "请复制";
      }
      window.setTimeout(() => {
        button.textContent = original;
      }, 1400);
    });
  });

  document.querySelectorAll(".section-heading h2[id]").forEach((heading) => {
    const label = heading.textContent?.trim();
    heading.insertAdjacentHTML(
      "beforeend",
      ` <a class="heading-anchor" href="#${heading.id}" aria-label="复制“${label}”章节链接">#</a>`,
    );
  });

  document.querySelectorAll(".heading-anchor").forEach((anchor) => {
    anchor.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(anchor.href);
      } catch (_) {
        // Setting the fragment in the URL still provides a stable fallback.
      }
    });
  });
})();
