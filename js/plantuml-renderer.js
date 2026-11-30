// 完全ブラウザ内完結型 PlantUML シーケンス図 SVG レンダラ（Python生成構文完全対応版）
function renderLocalSequenceSvg(pumlText) {
  const lines = pumlText.split("\n").map((l) => l.trim()).filter(Boolean);
  const participants = [];
  const participantMap = {};
  const steps = [];

  lines.forEach((line) => {
    let m;
    if (line.startsWith("@") || line.startsWith("!") || line.startsWith("scale ") || line.startsWith("skinparam ")) {
      return;
    }
    if (line.includes("-[hidden]>")) {
      return;
    }

    if ((m = line.match(/^(actor|participant)\s+"([^"]+)"\s+as\s+(\S+)/))) {
      const item = { kind: m[1], label: m[2], id: m[3] };
      participants.push(item);
      participantMap[item.id] = participants.length - 1;
    } else if ((m = line.match(/^activate\s+(\S+)$/))) {
      steps.push({ type: "activate", target: m[1] });
    } else if ((m = line.match(/^deactivate\s+(\S+)$/))) {
      steps.push({ type: "deactivate", target: m[1] });
    } else if ((m = line.match(/^destroy\s+(\S+)$/))) {
      steps.push({ type: "destroy", target: m[1] });
    } else if ((m = line.match(/^(\S+)\s*->\s*(\S+)\s*\*\*\s*:\s*(.+)$/))) {
      steps.push({ type: "create", src: m[1], tgt: m[2], label: m[3] });
    } else if ((m = line.match(/^(\S+)\s*->\s*(\S+)(\s*\+\+)?\s*:\s*(.+)$/))) {
      steps.push({ type: "call", src: m[1], tgt: m[2], autoActivate: Boolean(m[3]), label: m[4] });
    } else if ((m = line.match(/^(\S+)\s*<--\s*(\S+)(\s*--)?(?:\s*:\s*(.*))?$/))) {
      steps.push({ type: "ret", tgt: m[1], src: m[2], autoDeactivate: Boolean(m[3]), label: m[4] || "" });
    } else if ((m = line.match(/^group\s+(.+)$/))) {
      steps.push({ type: "group_start", label: m[1] });
    } else if ((m = line.match(/^else\s*(.*)$/))) {
      steps.push({ type: "group_else", label: m[1] });
    } else if (line === "end") {
      steps.push({ type: "group_end" });
    }
  });

  const colWidth = 185;
  const startX = 100;
  const headerY = 55;
  const stepHeight = 38;
  const visibleSteps = steps.filter((s) => s.type !== "activate" && s.type !== "deactivate");
  const width = Math.max(460, startX * 2 + Math.max(0, participants.length - 1) * colWidth);
  const height = headerY + 70 + visibleSteps.length * stepHeight;

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("xmlns", svgNS);
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const defs = document.createElementNS(svgNS, "defs");
  defs.innerHTML = `
    <marker id="arrow-solid" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto">
      <path d="M0,0 L0,6 L9,3 z" fill="#1e293b" />
    </marker>
    <marker id="arrow-dash" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto">
      <path d="M0,0 L0,6 L9,3 z" fill="#475569" />
    </marker>
  `;
  svg.appendChild(defs);

  const bg = document.createElementNS(svgNS, "rect");
  bg.setAttribute("width", width);
  bg.setAttribute("height", height);
  bg.setAttribute("fill", "#ffffff");
  svg.appendChild(bg);

  // ライフラインとヘッダーボックス
  participants.forEach((p, idx) => {
    const x = startX + idx * colWidth;

    const line = document.createElementNS(svgNS, "line");
    line.setAttribute("x1", x);
    line.setAttribute("y1", headerY + 12);
    line.setAttribute("x2", x);
    line.setAttribute("y2", height - 25);
    line.setAttribute("stroke", "#94a3b8");
    line.setAttribute("stroke-dasharray", "5,5");
    svg.appendChild(line);

    const rect = document.createElementNS(svgNS, "rect");
    rect.setAttribute("x", x - 54);
    rect.setAttribute("y", 16);
    rect.setAttribute("width", 108);
    rect.setAttribute("height", 34);
    rect.setAttribute("rx", p.kind === "actor" ? 17 : 4);
    rect.setAttribute("fill", p.kind === "actor" ? "#eff6ff" : "#fefce8");
    rect.setAttribute("stroke", p.kind === "actor" ? "#2563eb" : "#ca8a04");
    rect.setAttribute("stroke-width", "1.5");
    svg.appendChild(rect);

    const text = document.createElementNS(svgNS, "text");
    text.setAttribute("x", x);
    text.setAttribute("y", 38);
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("font-size", "13");
    text.setAttribute("font-weight", "bold");
    text.setAttribute("fill", "#1e293b");
    text.textContent = p.label;
    svg.appendChild(text);
  });

  // アクティベーションバー（実行枠）用のレイヤー
  const activationLayer = document.createElementNS(svgNS, "g");
  svg.appendChild(activationLayer);

  const messageLayer = document.createElementNS(svgNS, "g");
  svg.appendChild(messageLayer);

  const activeStartY = {};
  let curY = headerY + 38;
  const groupStack = [];

  const startActivation = (id, y) => {
    if (activeStartY[id] === undefined) {
      activeStartY[id] = y;
    }
  };

  const endActivation = (id, y) => {
    if (activeStartY[id] !== undefined) {
      const idx = participantMap[id];
      if (idx !== undefined) {
        const x = startX + idx * colWidth;
        const barH = Math.max(12, y - activeStartY[id]);
        const bar = document.createElementNS(svgNS, "rect");
        bar.setAttribute("x", x - 5);
        bar.setAttribute("y", activeStartY[id]);
        bar.setAttribute("width", 10);
        bar.setAttribute("height", barH);
        bar.setAttribute("fill", "#ffffff");
        bar.setAttribute("stroke", "#475569");
        bar.setAttribute("stroke-width", "1.2");
        activationLayer.appendChild(bar);
      }
      delete activeStartY[id];
    }
  };

  steps.forEach((st) => {
    if (st.type === "activate") {
      startActivation(st.target, curY - 12);
    } else if (st.type === "deactivate") {
      endActivation(st.target, curY - 8);
    } else if (st.type === "group_start") {
      groupStack.push({ startY: curY - 14, label: st.label });
      const tag = document.createElementNS(svgNS, "text");
      tag.setAttribute("x", 24);
      tag.setAttribute("y", curY + 3);
      tag.setAttribute("font-size", "12");
      tag.setAttribute("font-weight", "bold");
      tag.setAttribute("fill", "#0f766e");
      tag.textContent = st.label;
      messageLayer.appendChild(tag);
      curY += stepHeight * 0.8;
    } else if (st.type === "group_else") {
      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", 16);
      line.setAttribute("y1", curY - 10);
      line.setAttribute("x2", width - 16);
      line.setAttribute("y2", curY - 10);
      line.setAttribute("stroke", "#0d9488");
      line.setAttribute("stroke-dasharray", "4,4");
      messageLayer.appendChild(line);

      const tag = document.createElementNS(svgNS, "text");
      tag.setAttribute("x", 24);
      tag.setAttribute("y", curY + 5);
      tag.setAttribute("font-size", "11");
      tag.setAttribute("fill", "#0f766e");
      tag.textContent = st.label || "else";
      messageLayer.appendChild(tag);
      curY += stepHeight * 0.8;
    } else if (st.type === "group_end") {
      const grp = groupStack.pop();
      if (grp) {
        const box = document.createElementNS(svgNS, "rect");
        box.setAttribute("x", 16);
        box.setAttribute("y", grp.startY);
        box.setAttribute("width", width - 32);
        box.setAttribute("height", curY - grp.startY);
        box.setAttribute("fill", "none");
        box.setAttribute("stroke", "#0d9488");
        box.setAttribute("stroke-width", "1.2");
        messageLayer.appendChild(box);
      }
      curY += stepHeight * 0.45;
    } else if (st.type === "destroy") {
      endActivation(st.target, curY);
      const idx = participantMap[st.target];
      if (idx !== undefined) {
        const x = startX + idx * colWidth;
        const cross = document.createElementNS(svgNS, "text");
        cross.setAttribute("x", x);
        cross.setAttribute("y", curY + 6);
        cross.setAttribute("text-anchor", "middle");
        cross.setAttribute("font-size", "18");
        cross.setAttribute("font-weight", "bold");
        cross.setAttribute("fill", "#dc2626");
        cross.textContent = "✕";
        messageLayer.appendChild(cross);
      }
      curY += stepHeight * 0.75;
    } else if (st.type === "call" || st.type === "create" || st.type === "ret") {
      const sIdx = participantMap[st.src];
      const tIdx = participantMap[st.tgt];
      if (sIdx !== undefined && tIdx !== undefined) {
        const x1 = startX + sIdx * colWidth;
        const x2 = startX + tIdx * colWidth;

        if (st.autoActivate) startActivation(st.tgt, curY);

        if (sIdx === tIdx) {
          // 自己呼び出し矢印
          const path = document.createElementNS(svgNS, "path");
          path.setAttribute("d", `M ${x1} ${curY - 8} L ${x1 + 36} ${curY - 8} L ${x1 + 36} ${curY + 10} L ${x1 + 4} ${curY + 10}`);
          path.setAttribute("fill", "none");
          path.setAttribute("stroke", "#1e293b");
          path.setAttribute("stroke-width", "1.5");
          path.setAttribute("marker-end", "url(#arrow-solid)");
          messageLayer.appendChild(path);

          if (st.label) {
            const lbl = document.createElementNS(svgNS, "text");
            lbl.setAttribute("x", x1 + 42);
            lbl.setAttribute("y", curY + 4);
            lbl.setAttribute("font-size", "11.5");
            lbl.setAttribute("fill", "#0f172a");
            lbl.textContent = st.label;
            messageLayer.appendChild(lbl);
          }
        } else {
          const arrow = document.createElementNS(svgNS, "line");
          arrow.setAttribute("x1", x1);
          arrow.setAttribute("y1", curY);
          arrow.setAttribute("x2", x2);
          arrow.setAttribute("y2", curY);
          arrow.setAttribute("stroke", st.type === "ret" ? "#475569" : "#1e293b");
          arrow.setAttribute("stroke-width", "1.5");
          if (st.type === "ret") {
            arrow.setAttribute("stroke-dasharray", "5,3");
            arrow.setAttribute("marker-end", "url(#arrow-dash)");
          } else {
            arrow.setAttribute("marker-end", "url(#arrow-solid)");
          }
          messageLayer.appendChild(arrow);

          if (st.label) {
            const lbl = document.createElementNS(svgNS, "text");
            lbl.setAttribute("x", (x1 + x2) / 2);
            lbl.setAttribute("y", curY - 6);
            lbl.setAttribute("text-anchor", "middle");
            lbl.setAttribute("font-size", "12");
            lbl.setAttribute("fill", "#0f172a");
            lbl.textContent = st.label;
            messageLayer.appendChild(lbl);
          }
        }

        if (st.autoDeactivate) endActivation(st.src, curY);
      }
      curY += stepHeight;
    }
  });

  // 最後まで開いていたアクティベーションバーを閉じる
  Object.keys(activeStartY).forEach((id) => {
    endActivation(id, curY - 12);
  });

  return svg;
}
