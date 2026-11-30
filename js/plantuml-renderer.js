// Python側が生成したPlantUMLコードを本家PlantUMLサーバーでSVG化し、そのままDOMに埋め込む
function encodePlantUml6Bit(b) {
  if (b < 10) return String.fromCharCode(48 + b);
  b -= 10;
  if (b < 26) return String.fromCharCode(65 + b);
  b -= 26;
  if (b < 26) return String.fromCharCode(97 + b);
  b -= 26;
  if (b === 0) return "-";
  if (b === 1) return "_";
  return "?";
}

function append3Bytes(b1, b2, b3) {
  const c1 = b1 >> 2;
  const c2 = ((b1 & 0x3) << 4) | (b2 >> 4);
  const c3 = ((b2 & 0xf) << 2) | (b3 >> 6);
  const c4 = b3 & 0x3f;
  return (
    encodePlantUml6Bit(c1 & 0x3f) +
    encodePlantUml6Bit(c2 & 0x3f) +
    encodePlantUml6Bit(c3 & 0x3f) +
    encodePlantUml6Bit(c4 & 0x3f)
  );
}

function encodePlantUml(pumlText) {
  const utf8Bytes = new TextEncoder().encode(pumlText);
  const compressed = window.pako.deflateRaw(utf8Bytes, { level: 9 });
  let encoded = "";
  for (let i = 0; i < compressed.length; i += 3) {
    if (i + 2 === compressed.length) {
      encoded += append3Bytes(compressed[i], compressed[i + 1], 0);
    } else if (i + 1 === compressed.length) {
      encoded += append3Bytes(compressed[i], 0, 0);
    } else {
      encoded += append3Bytes(compressed[i], compressed[i + 1], compressed[i + 2]);
    }
  }
  return encoded;
}

function renderLocalSequenceSvg(pumlText) {
  const container = document.createElement("div");
  container.className = "puml-svg-holder";
  container.innerHTML = '<div class="svg-loading-msg">シーケンス図を描画中...</div>';

  try {
    const encoded = encodePlantUml(pumlText);
    const svgUrl = `https://www.plantuml.com/plantuml/svg/${encoded}`;

    fetch(svgUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((svgText) => {
        const parser = new DOMParser();
        const doc = parser.parseFromString(svgText, "image/svg+xml");
        const svgEl = doc.querySelector("svg");
        if (svgEl) {
          svgEl.style.maxWidth = "none";
          svgEl.style.display = "block";
          container.innerHTML = "";
          container.appendChild(svgEl);
        } else {
          throw new Error("SVG要素の解析に失敗しました");
        }
      })
      .catch((err) => {
        // fetchがブロックされた場合はimgタグ表示にフォールバック
        const img = document.createElement("img");
        img.src = svgUrl;
        img.alt = "PlantUML Sequence Diagram";
        img.style.maxWidth = "none";
        img.style.display = "block";
        img.onerror = () => {
          container.innerHTML = `<div class="placeholder-text">図の取得に失敗しました (${err.message})</div>`;
        };
        container.innerHTML = "";
        container.appendChild(img);
      });
  } catch (e) {
    container.innerHTML = `<div class="placeholder-text">エンコードエラー: ${e.message}</div>`;
  }

  return container;
}
