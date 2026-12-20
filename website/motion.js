// The same mark is drawn at icon size and inside the 1920 × 1200 graph screenshot.
const mark = `
  <g fill="#2ec4b6" stroke="#2ec4b6" stroke-width="1.5" stroke-linejoin="round">
    <path class="spike" d="M14.98 28.14 9.05 20.75 18.42 22.19Z"/>
    <path class="spike" d="M20.67 20.01 18.39 8.39 26.74 16.79Z"/>
    <path class="spike" d="M29.81 16.13 33.88 7.07 36.66 16.61Z"/>
  </g>
  <path class="letter" d="M34 36.37 H48.83 A17 17 0 1 1 45.4 23.53" pathLength="1" stroke="#f5a524" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  <circle class="commit" cx="34" cy="36.37" r="5" fill="#1c1c1e" stroke="#ff6b5b" stroke-width="3.2"/>`;

function animateMark(root, delay, speed) {
  function run(element, frames, start, duration) {
    element.style.transformBox = "fill-box";
    element.style.transformOrigin = "center";
    element.animate(frames, {
      delay: delay + start * speed,
      duration: duration * speed,
      easing: "cubic-bezier(.33,0,.2,1)",
      fill: "both",
    });
  }
  run(root.querySelector(".commit"), { transform: ["scale(0)", "scale(1.3)", "scale(1)"] }, 0, 330);
  run(root.querySelector(".letter"), { strokeDasharray: ["0 1", "1 1"], opacity: [0, 1, 1] }, 95, 710);
  root.querySelectorAll(".spike").forEach((el, i) => {
    run(el, { transform: ["translateY(6px) scale(0)", "scale(1.2)", "scale(1)"] }, 460 + i * 75, 245);
  });
}

function playIcon(brand) {
  if (brand.querySelector("svg")) return;
  brand.insertAdjacentHTML(
    "beforeend",
    `<svg aria-hidden="true" viewBox="0 0 64 64" style="position:absolute;left:0;width:26px;height:26px;border-radius:6px;background:#232325">
    <g transform="translate(32 32) scale(.84) translate(-32 -32)">${mark}</g>
  </svg>`,
  );
  const icon = brand.querySelector("svg");
  animateMark(icon, 0, 0.68);
  icon.animate({ opacity: [1, 0] }, { delay: 610, duration: 110 }).onfinish = () => icon.remove();
}

function playGraph(panel) {
  const lanes = [
    ["#f5a524", "M-50 600 H960"],
    ["#2ec4b6", "M-50 412 H545 C735 412 665 600 845 600 H960"],
    ["#ff6b5b", "M-50 788 H595 C785 788 715 600 895 600 H960"],
    ["#2ec4b6", "M1970 600 H960"],
    ["#f5a524", "M1970 412 H1400 C1210 412 1280 600 1100 600 H960"],
    ["#ff6b5b", "M1970 788 H1340 C1150 788 1220 600 1040 600 H960"],
  ];
  panel.insertAdjacentHTML(
    "beforeend",
    `<svg aria-hidden="true" viewBox="0 0 1920 1200" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none">
    <defs>
      <radialGradient id="dna-bg"><stop stop-color="#272b33"/><stop offset="1" stop-color="#141518"/></radialGradient>
      <linearGradient id="dna-gold" x2="0" y2="1"><stop stop-color="#ffda74"/><stop offset="1" stop-color="#f5930e"/></linearGradient>
      <pattern id="dna-dots" width="48" height="48" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.5" fill="#ffffff20"/></pattern>
    </defs>
    <g class="backdrop"><rect width="1920" height="1200" fill="url(#dna-bg)"/><rect width="1920" height="1200" fill="url(#dna-dots)"/></g>
    <g class="lanes" fill="none" stroke-width="6">
      ${lanes.map(([color, d]) => `<g stroke="${color}"><path d="${d}" pathLength="1"/><circle r="13" fill="#191b21"/><circle r="13" fill="#191b21"/><circle r="13" fill="#191b21"/></g>`).join("")}
    </g>
    <g class="travel"><g transform="translate(960 600) scale(7) translate(-34 -36.37)" style="filter:drop-shadow(0 1px 0 #713804) drop-shadow(0 2px 2px #0005)">${mark}</g></g>
    <g class="graph" stroke-linecap="round" stroke-width="5" fill="none">
      <path d="M445 267 V1083 M445 267 V123" stroke="#e9a23b"/>
      <path d="M445 363 Q472 363 472 336 V171 H565" stroke="#57c3a4"/>
      <path d="M445 267 H471 Q498 267 498 294 V575 Q498 603 470 603 H445" stroke="#8db84a"/>
    </g>
  </svg>`,
  );
  const svg = panel.lastElementChild;
  svg.animate({ opacity: [0, 1] }, 160);
  const select = (selector) => svg.querySelector(selector);
  select(".letter").setAttribute("stroke", "url(#dna-gold)");
  animateMark(svg, 405, 1);
  // A soft pulse links the incoming commits to the new center of the mark.
  select(".lanes").insertAdjacentHTML(
    "afterend",
    '<circle class="pulse" cx="960" cy="600" r="52" stroke="#ff8d70" stroke-width="4" fill="none"/>',
  );
  const pulse = select(".pulse");
  pulse.style.transformOrigin = "960px 600px";
  tween(pulse, { transform: ["scale(.35)", "scale(3.2)"], opacity: [0, 0.8, 0] }, 425, 535);
  function tween(element, frames, delay, duration) {
    return element.animate(frames, { delay, duration, fill: "both", easing: "cubic-bezier(.45,0,.2,1)" });
  }
  svg.querySelectorAll(".lanes g").forEach((lane, i) => {
    const path = lane.querySelector("path");
    tween(path, { strokeDasharray: ["0 1", "1 1"] }, i * 15, 450);
    lane.querySelectorAll("circle").forEach((node, j) => {
      node.style.offsetPath = 'path("' + path.getAttribute("d") + '")';
      tween(node, { offsetDistance: ["0%", "100%"] }, i * 15 + j * 75, 450);
    });
  });
  tween(select(".lanes"), { opacity: [1, 0] }, 480, 260);
  tween(select(".backdrop"), { opacity: [1, 0] }, 1330, 520);
  const travel = select(".travel");
  travel.style.transformOrigin = "960px 600px";
  // Land on the main branch node, then trace the actual lanes of graph-dark.
  tween(travel, { transform: ["translate(0,0) scale(1)", "translate(-515px,-333px) scale(.145)"] }, 1330, 515);
  tween(travel, { opacity: [1, 0] }, 1790, 150);
  for (const path of svg.querySelectorAll(".graph path")) {
    path.setAttribute("pathLength", "1");
    tween(path, { strokeDasharray: ["0 1", "1 1"] }, 1740, 360);
  }
  tween(select(".graph"), { opacity: [0, 1, 1, 0] }, 1740, 510).onfinish = () => svg.remove();
}

export function initMotion() {
  const brand = document.querySelector(".site-header .brand");
  const panel = document.querySelector(".hero-showcase .window-frame");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  if (!brand || !panel || !Element.prototype.animate || !window.IntersectionObserver) return;
  brand.style.position = "relative";
  const hover = () => {
    if (!reduced.matches) playIcon(brand);
  };
  brand.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "touch") hover();
  });
  brand.addEventListener("focus", () => {
    if (brand.matches(":focus-visible")) hover();
  });

  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.intersectionRatio >= 0.55)) return;
      observer.disconnect();
      if (reduced.matches) return;
      try {
        if (sessionStorage.getItem("gitilla.graphIntro")) return;
        sessionStorage.setItem("gitilla.graphIntro", "1");
      } catch {
        /* Storage can be disabled. The observer still runs only once. */
      }
      playGraph(panel);
    },
    { threshold: 0.55 },
  );
  const stop = () => {
    observer.disconnect();
    panel.querySelector("svg")?.remove();
  };
  reduced.addEventListener("change", () => {
    stop();
    brand.querySelector("svg")?.remove();
  });
  if (!reduced.matches) observer.observe(panel);
  return stop;
}
