type Paint = string | CanvasGradient;
const gold = "#f5a524",
  red = "#ff6b5b",
  mint = "#2ec4b6",
  tau = Math.PI * 2;
const fins = [
  [14.98, 28.14, 9.05, 20.75, 18.42, 22.19],
  [20.67, 20.01, 18.39, 8.39, 26.74, 16.79],
  [29.81, 16.13, 33.88, 7.07, 36.66, 16.61],
];
const clamp = (x: number) => Math.min(1, Math.max(0, x)),
  smooth = (x: number) => x * x * (3 - 2 * x),
  ease = (x: number) => smooth(clamp(x)),
  pop = (x: number) => 1 + 2.5 * (x - 1) ** 3 + 1.5 * (x - 1) ** 2;

function createRenderer(c: CanvasRenderingContext2D) {
  function dot(x: number, y: number, r: number, col: Paint, w = 0) {
    c.beginPath();
    c.arc(x, y, r, 0, tau);
    if (w) {
      c.lineWidth = w;
      c.strokeStyle = col;
      c.stroke();
    } else {
      c.fillStyle = col;
      c.fill();
    }
  }
  function glow(x: number, y: number, r: number, col: string, alpha: number) {
    c.save();
    c.globalAlpha *= alpha;
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, col);
    g.addColorStop(1, col + "00");
    dot(x, y, r, g);
    c.restore();
  }
  function gradient(x: number, y: number, u: number, v: number, colors: string[]) {
    const g = c.createLinearGradient(x, y, u, v);
    colors.forEach((s, i) => g.addColorStop(i / (colors.length - 1), s));
    return g;
  }
  function crest(i: number, k: number, col: Paint) {
    if (k <= 0) return;
    const [x, y, a, b, u, v] = fins[i],
      X = (x + u) / 2,
      Y = (y + v) / 2;
    c.save();
    c.translate(X, Y);
    c.scale(k, k);
    c.beginPath();
    c.moveTo(x - X, y - Y);
    c.lineTo(a - X, b - Y);
    c.lineTo(u - X, v - Y);
    c.closePath();
    c.fillStyle = c.strokeStyle = col;
    c.lineWidth = 1.5;
    c.fill();
    c.stroke();
    c.restore();
  }
  const bg = "#141518";
  function track(d: string) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    const length = path.getTotalLength();
    return {
      shape: new Path2D(d),
      at: (k: number) => path.getPointAtLength(clamp(k) * length),
      length,
    };
  }
  // Geometry in the original 64 × 64 logo coordinate system.
  const letter = track("M34 36.37 H48.83 A17 17 0 1 1 45.4 23.53");
  const branches = [
    track("M-90 36.37 H34"),
    track("M156 60 H92 C63 60 74 36.37 48 36.37 H34"),
    track("M-90 12 H-18 C8 12 -1 36.37 24 36.37 H34"),
    track("M156 12 H109 C82 12 95 36.37 60 36.37 H34"),
    track("M-90 61 H-8 C14 61 6 36.37 34 36.37"),
  ];
  const tips = fins.map(([, , a, b], i) =>
    track(
      "M" +
        (-96 - 15 * i) +
        " 12 H-18 C" +
        (5 + i * 4) +
        " 12 " +
        (a - 19) +
        " " +
        (b - 7) +
        " " +
        a +
        " " +
        b,
    ),
  );
  function line(
    path: ReturnType<typeof track>,
    from: number,
    to: number,
    color: Paint,
    width: number,
  ) {
    if (to <= from) return;
    c.save();
    c.strokeStyle = color;
    c.lineWidth = width;
    c.setLineDash([0, from * path.length, (to - from) * path.length, path.length + 1]);
    c.stroke(path.shape);
    c.restore();
  }
  function alpha(a: number, draw: () => void) {
    if (a <= 0) return;
    c.save();
    c.globalAlpha *= clamp(a);
    draw();
    c.restore();
  }
  // Branches meet at the center of the red commit.
  function flow(t: number) {
    branches.forEach((path, i) => {
      const col = [gold, red, mint, gold, red][i],
        u = clamp((t + 85 - i * 22) / (i ? 630 : 610));
      const head = 1 - (1 - u) ** 1.37,
        tail = ease((t - 335 - i * 18) / 380);
      alpha(1 - tail, () => {
        alpha(0.24, () => line(path, 0, 1, col, 0.35));
        line(path, tail, head, col, i ? 0.68 : 1.12);
        for (let j = 0; j < 5; j++) {
          const q = head - j * 0.175 * (1 - tail);
          if (q <= tail) continue;
          const { x, y } = path.at(q);
          glow(x, y, 7, col, j ? 0.12 : 0.35);
          dot(x, y, 1.65, bg);
          dot(x, y, 1.65, col, 0.75);
          if (!j) dot(x, y, 0.81, "#fff5ce");
        }
      });
    });
  }
  // Each trail ends at the tip of a crest.
  function animateCrests(t: number) {
    tips.forEach((path, i) => {
      const u = clamp((t - 360 - 87 * i) / 635),
        q = 1 - (1 - u) ** 1.7;
      const p = path.at(q),
        fade = 1 - ease((u - 0.9) / 0.1);
      alpha(fade, () => {
        for (let j = 1; j <= 16; j++) {
          const f = q - j * 0.021;
          alpha(1 - j / 17, () =>
            line(path, Math.max(0, f), Math.max(0, f + 0.021), mint, 1.15 - j * 0.06),
          );
        }
        glow(p.x, p.y, 8, mint, 0.45);
        dot(p.x, p.y, 1.8, mint);
        dot(p.x, p.y, 0.93, "#cffff2");
      });
      const k = pop(clamp((t - 925 - i * 87) / 235));
      c.save();
      c.translate(-0.25, 1.15);
      crest(i, k, "#08645d");
      c.restore();
      crest(i, k, gradient(19, 6, 24, 23, ["#95ffed", "#36deca", "#19a997"]));
    });
  }
  function burst(t: number, x: number, y: number, col: string, n: number) {
    const u = clamp(t / 410),
      d = 1 - (1 - u) ** 3;
    alpha((1 - u) ** 2, () => {
      for (let i = 0; i < n; i++) {
        const a = i * 2.4,
          r = 5 + d * (8 + ((i * 13) % 16));
        c.save();
        c.translate(x + r * Math.cos(a), y + r * Math.sin(a));
        c.rotate(a);
        c.fillStyle = i % 3 ? col : "#fff2d6";
        c.fillRect(0, 0, (1 - u) * 2 + 0.25, 0.42);
        c.restore();
      }
    });
  }
  function logo(t: number) {
    const p = ease((t - 510) / 680),
      k = pop(clamp((t - 425) / 260)),
      tip = letter.at(p);
    const w = 1.1 + 5.4 * ease((t - 525) / 315);
    animateCrests(t);
    if (p > 0) {
      for (let z = 8; z > 0; z--) {
        c.save();
        c.translate(-0.055 * z, 0.24 * z);
        line(letter, 0, p, z === 8 ? "#853709" : "#c35a0b", w);
        c.restore();
      }
      line(letter, 0, p, gradient(20, 12, 39, 52, ["#ffe28a", "#ffbd3c", "#f89915"]), w);
      line(letter, 0, p, gradient(20, 16, 46, 51, ["#ffce54", "#ffad21", "#f58a10"]), w * 0.89);
      const x = -1 + 72 * ease((t - 1020) / 545);
      line(
        letter,
        0,
        p,
        gradient(x - 8, 34, x + 8, 27, ["#fff9de00", "#fff5c28a", "#fff9de00"]),
        w,
      );
      alpha(1 - ease((t - 1010) / 210), () => {
        glow(tip.x, tip.y, 11, gold, 0.46);
        dot(tip.x, tip.y, w * 0.32, "#fff0ac");
      });
    }
    if (k > 0) {
      const u = clamp((t - 495) / 470);
      alpha(1 - u, () => dot(34, 36.37, 5 + u * 23, red, 0.58 * (1 - u) + 0.05));
      glow(34, 36.37, 16, red, 0.42 * (1 - u));
      dot(34, 37.38, 5 * k, "#992d29", 3.3 * k);
      dot(34, 36.37, 5 * k, bg);
      dot(34, 36.37, 5 * k, gradient(33, 30, 36, 43, ["#ff9b80", "#ff6b5b", "#f94d42"]), 3.2 * k);
    }
    if (t > 512) burst(t - 512, 34, 36.37, gold, 20);
    if (t > 1135) burst(t - 1135, 45.4, 23.53, gold, 9);
  }
  return function draw(t: number) {
    const unit = c.canvas.width / 200;
    c.setTransform(unit, 0, 0, unit, 68 * unit, 18 * unit);
    c.fillStyle = bg;
    c.fillRect(-68, -18, 200, 100);
    c.lineJoin = c.lineCap = "round";
    glow(32, 29, 76, "#424857", 0.24);
    const end = ease((t - 1100) / 495),
      hit = Math.sin(Math.PI * clamp((t - 485) / 340));
    alpha(0.24 * (1 - end), () => {
      for (let x = -64; x < 132; x += 6)
        for (let y = -16; y < 82; y += 6) dot(x, y, 0.155, "#919aaa");
    });
    c.save();
    c.translate(32, 32 - 8 * end);
    const scale = 1 + 0.088 * hit + 0.12 * (1 - ease(t / 760));
    c.scale(scale, scale);
    c.rotate(-0.08 * hit);
    c.translate(-32, -32);
    flow(t);
    logo(t);
    c.restore();
    c.font = "650 10px system-ui";
    c.fillStyle = "#f8f8fa";
    c.textAlign = "center";
    c.letterSpacing = "-0.45px";
    const word = "Gitilla",
      left = 32 - c.measureText(word).width / 2;
    for (let i = 0; i < word.length; i++) {
      const u = ease((t - 1180 - 31 * i) / 315);
      alpha(u, () =>
        c.fillText(
          word[i],
          left + c.measureText(word.slice(0, i)).width + c.measureText(word[i]).width / 2,
          61 + 5 * (1 - u),
        ),
      );
    }
  };
}

let startupDoneResolve: (() => void) | null = null;
let startupDonePromise: Promise<void> | null = null;

/** Resolves once the startup logo animation finishes or is skipped (or immediately if none ran). */
export function whenStartupAnimationDone(): Promise<void> {
  return startupDonePromise ?? Promise.resolve();
}

// Called once per window, independently of React renders and session restoration.
export function playStartupAnimation() {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (reducedMotion.matches) return;

  startupDonePromise = new Promise<void>((resolve) => {
    startupDoneResolve = resolve;
  });
  const finish = () => {
    startupDoneResolve?.();
    startupDoneResolve = null;
  };

  const overlay = document.createElement("div");
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:#141518";
  const canvas = document.createElement("canvas");
  canvas.style.cssText =
    "width:min(100vw,180vh,860px);mask-image:radial-gradient(ellipse closest-side,black 72%,transparent)";
  canvas.height = Math.round(
    Math.min(innerWidth / 2, innerHeight * 0.9, 430) * Math.min(devicePixelRatio, 2),
  );
  canvas.width = canvas.height * 2;
  const context = canvas.getContext("2d");
  if (!context || !canvas.width) {
    finish();
    return;
  }

  let frame = 0;
  const duration = 1750;
  const timeout = window.setTimeout(dismiss, duration + 250);
  function dismiss() {
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
    window.removeEventListener("keydown", dismiss, true);
    reducedMotion.removeEventListener("change", dismiss);
    overlay.remove();
    finish();
  }

  try {
    const draw = createRenderer(context);
    draw(0);
    overlay.append(canvas);
    document.body.append(overlay);
    overlay.addEventListener("click", dismiss);
    window.addEventListener("keydown", dismiss, true);
    reducedMotion.addEventListener("change", dismiss);
    const start = performance.now();
    function animate(now: number) {
      const elapsed = Math.max(0, now - start);
      if (elapsed >= duration) {
        dismiss();
        return;
      }
      try {
        draw(elapsed);
      } catch {
        dismiss();
        return;
      }
      overlay.style.opacity = String(1 - ease((elapsed - 1540) / 210));
      frame = requestAnimationFrame(animate);
    }
    frame = requestAnimationFrame(animate);
  } catch {
    // Unsupported canvas or SVG features must never block startup.
    dismiss();
  }
}
