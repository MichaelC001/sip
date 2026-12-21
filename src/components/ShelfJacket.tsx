/**
 * [INPUT]: ShelfCover 提供书籍标识、书名、作者和实际封面宽度。fonts 解析宋体。
 * [OUTPUT]: ShelfJacket 为缺图书籍排印封面。静态 Canvas 绘制下半页版画和装订压痕。
 * [POS]: 只在没有封面或原图加载失败时挂载。书籍标识决定版式，改名和排序不换图。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Canvas, computed, Text, View, type CanvasRenderingContext2D } from "nsh";
import { resolveFontFamily } from "../utils/fonts";

type Brush = CanvasRenderingContext2D;

// 纸色、正文、远景、近景、点色。原图封面不参与配色。
const inks = [
  ["#F5EDDA", "#33362D", "#A6B49D", "#335A51", "#DA6D41"],
  ["#E5ECEA", "#192F42", "#86AFBA", "#284D66", "#CF7543"],
  ["#2B3C58", "#FFF0CC", "#657E99", "#17283F", "#F1BF74"],
  ["#F1E3CE", "#482922", "#D89778", "#864637", "#B8522F"],
  ["#214940", "#F0ECD4", "#6E9283", "#0F3432", "#F1CA82"],
  ["#EBE4D5", "#342F2A", "#C3AB8B", "#555044", "#A94C36"],
  ["#E9E4EB", "#3C3042", "#BAA8BD", "#65516D", "#BE5E49"],
  ["#923C2E", "#FFF0D6", "#DD9074", "#622B29", "#F1BF71"],
] as const;

function edition(id: string) {
  let value = 0;
  for (const c of id) value = Math.imul(31, value) + c.charCodeAt(0) | 0;
  const key = value >>> 0;
  return { ink: inks[key % inks.length], motif: (key + Math.floor(key / 7)) % 7, mirror: (key % 3) === 0 };
}

function circle(c: Brush, x: number, y: number, radius: number, fill: string) {
  c.fillStyle = fill;
  c.beginPath();
  c.arc(x, y, radius, 0, Math.PI * 2);
  c.fill();
}

function hillside(c: Brush, fill: string, edge: number, a: number, b: number, end: number) {
  c.beginPath();
  c.moveTo(0, edge);
  c.bezierCurveTo(46, a, 76, b, 120, end);
  c.lineTo(120, 168);
  c.lineTo(0, 168);
  c.closePath();
  c.fillStyle = fill;
  c.fill();
}

function print(c: Brush, design: ReturnType<typeof edition>) {
  const [paper, ink, far, near, spot] = design.ink;
  c.fillStyle = paper;
  c.fillRect(0, 0, 120, 168);
  c.save();
  if (design.mirror) {
    c.translate(120, 0);
    c.scale(-1, 1);
  }
  if (design.motif === 0) {
    // 日出与山脊
    circle(c, 83, 106, 15, spot);
    hillside(c, far, 110, 91, 148, 111);
    hillside(c, near, 148, 142, 95, 106);
    c.strokeStyle = paper;
    c.lineWidth = 0.7;
    for (let i = 0; i < 4; i++) {
      c.beginPath();
      c.moveTo(0, 148 + 5 * i);
      c.bezierCurveTo(50, 128 + 6 * i, 79, 163 + 3 * i, 120, 139 + 7 * i);
      c.stroke();
    }
  } else if (design.motif === 1) {
    // 港口
    circle(c, 37, 107, 10, spot);
    hillside(c, far, 128, 118, 139, 103);
    c.fillStyle = near;
    c.fillRect(0, 133, 120, 35);
    c.fillStyle = paper;
    c.beginPath();
    c.moveTo(78, 130);
    c.lineTo(78, 96);
    c.lineTo(59, 130);
    c.closePath();
    c.fill();
    c.fillStyle = spot;
    c.beginPath();
    c.moveTo(81, 130);
    c.lineTo(81, 108);
    c.lineTo(94, 130);
    c.fill();
    c.fillStyle = far;
    for (let i = 0; i < 6; i++) c.fillRect(60 + (i % 3) * 5, 137 + 4 * i, 37 - i * 5, 1.1);
  } else if (design.motif === 2) {
    // 轨道
    circle(c, 72, 155, 43, near);
    c.strokeStyle = far;
    c.lineWidth = 0.9;
    for (let i = 0; i < 5; i++) {
      c.beginPath();
      c.ellipse(66, 136, 48 + 7 * i, 13 + 5 * i, -0.49, 0, Math.PI * 2);
      c.stroke();
    }
    circle(c, 45, 112, 11, spot);
    circle(c, 101, 105, 3.2, ink);
    circle(c, 80, 150, 4.5, paper);
  } else if (design.motif === 3) {
    // 柱廊与光
    circle(c, 92, 111, 23, spot);
    c.fillStyle = far;
    c.fillRect(0, 111, 120, 57);
    for (let i = 0; i < 4; i++) {
      const x = 3 + i * 33;
      c.beginPath();
      c.moveTo(x, 168);
      c.lineTo(x, 133);
      c.arc(x + 13, 133, 13, Math.PI, 2 * Math.PI);
      c.lineTo(x + 26, 168);
      c.closePath();
      c.fillStyle = near;
      c.fill();
      c.fillStyle = paper;
      c.beginPath();
      c.moveTo(x + 10, 168);
      c.lineTo(x + 26, 139);
      c.lineTo(x + 26, 168);
      c.fill();
    }
  } else if (design.motif === 4) {
    // 山谷里的河
    circle(c, 33, 102, 12, spot);
    hillside(c, far, 91, 111, 140, 103);
    hillside(c, near, 154, 134, 101, 108);
    c.fillStyle = paper;
    c.beginPath();
    c.moveTo(71, 118);
    c.bezierCurveTo(16, 141, 116, 143, 35, 168);
    c.lineTo(63, 168);
    c.bezierCurveTo(117, 141, 21, 135, 71, 118);
    c.fill();
  } else if (design.motif === 5) {
    // 套色圆弧
    circle(c, 90, 130, 34, spot);
    circle(c, 28, 161, 59, near);
    c.lineWidth = 1.2;
    c.strokeStyle = far;
    for (let i = 0; i < 10; i++) {
      c.beginPath();
      c.arc(28, 161, 6 + i * 5.4, Math.PI, Math.PI * 2.25);
      c.stroke();
    }
  } else {
    // 海岸和灯塔
    circle(c, 39, 119, 25, far);
    c.fillStyle = near;
    c.fillRect(0, 134, 120, 34);
    c.fillStyle = paper;
    c.fillRect(34, 108, 10, 26);
    c.fillStyle = spot;
    c.fillRect(32, 105, 14, 6);
    c.fillRect(36, 102, 6, 3);
    c.fillRect(34, 119, 10, 4);
    hillside(c, far, 159, 132, 171, 118);
  }
  c.restore();

  const binding = c.createLinearGradient(0, 0, 12, 0);
  binding.addColorStop(0, "rgba(0,0,0,0.16)");
  binding.addColorStop(0.2, "rgba(255,255,255,0.13)");
  binding.addColorStop(0.52, "rgba(0,0,0,0.08)");
  binding.addColorStop(0.77, "rgba(255,255,255,0.08)");
  binding.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = binding;
  c.fillRect(0, 0, 12, 168);
}

function compose(title: string) {
  const text = title.trim();
  const length = [...text].length;
  const cjk = /^[\u3400-\u9fff\u3040-\u30ff]+$/.test(text);
  if (cjk && length > 5 && length <= 12) {
    const split = Math.ceil(length / 2);
    return { text: text.slice(0, split) + "\n" + text.slice(split), size: Math.min(19, 91 / split) };
  }
  return { text, size: length <= 4 ? 21 : length <= 7 ? 17.8 : length <= 14 ? 16 : 14.5 };
}

export function ShelfJacket(p: { id: string; width: number; title: string; author: string }) {
  const design = computed(() => edition(p.id));
  const heading = computed(() => compose(p.title));
  const k = () => p.width / 120;
  const small = () => p.width < 80;
  const size = () => small() ? Math.max(7, heading().size * k()) : heading().size * k();
  return (
    <View testID={`jacket-${p.id}`} class="w-full h-full relative">
      <Canvas style={{ position: "absolute", left: 0, top: 0, width: p.width, height: Math.round(p.width * 1.4), pointerEvents: "none" }}
        draw={(c, bounds) => {
          c.scale(bounds.width / 120, bounds.height / 168);
          print(c, design());
        }} />
      <View style={{ marginLeft: 16 * k(), marginRight: 9 * k(), marginTop: 17 * k(), height: 74 * k(), overflow: "hidden" }}>
        <Text class={small() ? "line-clamp-2 font-semibold" : "line-clamp-3 font-semibold"}
          style={{ fontFamily: resolveFontFamily("Noto Serif SC"), fontSize: size(), lineHeight: Math.ceil(size() * 1.2), color: design().ink[1] }}>
          {heading().text}
        </Text>
        <If when={!small() && !!p.author}>
          <Text class="line-clamp-1" style={{ color: design().ink[1], marginTop: 6 * k(), fontSize: Math.max(10, 10 * k()) }}>
            {p.author}
          </Text>
        </If>
      </View>
    </View>
  );
}
