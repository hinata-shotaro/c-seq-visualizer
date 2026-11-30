// 完全オフライン（ローカル完結）用のPlantUMLシーケンス図SVGレンダラ
let svgMarkerUid = 0;

function renderLocalSequenceSvg(pumlText) {
  const markerUid = ++svgMarkerUid;
  const solidMarkerId = `arrow-solid-${markerUid}`;
  const dashMarkerId = `arrow-dash-${markerUid}`;
  const lines = pumlText.split("\n").map((l) => l.trim()).filter(Boolean);
  const participants = [];
  const participantMap = {};
  const steps = [];

  lines.forEach((line) => {
    let m;
    if ((m = line.match(/^(actor|participant)\s+"([^"]+)"\s+as\s+(\S+)/))) {
      const item = { kind: m[1], label: m[2], id: m[3] };
      participants.push(item);
      participantMap[item.id] = participants.length - 1;
    } else if ((m = line.match(/^(\S+)\s*->\s*(\S+)\s*\*\*\s*:\s*(.+)$/))) {
      steps.push({ type: "create", src: m[1], tgt: m[2], label: m[3] });
    } else if ((m = line.match(/^(\S+)\s*->\s*(\S+)(?:\s*\+\+)?\s*:\s*(.+)$/))) {
      steps.push({ type: "call", src: m[1], tgt: m[2], label: m[3] });
    } else if ((m = line.match(/^(\S+)\s*<--\s*(\S+)(?:\s*--)?(?:\s*:\s*(.*))?$/))) {
      steps.push({ type: "ret", tgt: m[1], src: m[2], label: m[3] || "" });
    } else if ((m = line.match(/^group\s+(.+)$/))) {
      steps.push({ type: "group_start", label: m[1] });
    } else if ((m = line.match(/^else\s*(.*)$/))) {
      steps.push({ type: "group_else", label: m[1] });
    } else if (line === "end") {
      steps.push({ type: "group_end" });
    } else if ((m = line.match(/^destroy\s+(\S+)$/))) {
      steps.push({ type: "destroy", target: m[1] });
    }
  });

  const colWidth = 175;
  const startX = 95;
  const headerY = 55;
  const stepHeight = 42;
  const width = Math.max(480, startX * 2 + Math.max(0, participants.length - 1) * colWidth);
  const height = headerY + 60 + steps.length * stepHeight;

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("xmlns", svgNS);
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const defs = document.createElementNS(svgNS, "defs");
  defs.innerHTML = `
    <marker id="${solidMarkerId}" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto">
      <path d="M0,0 L0,6 L9,3 z" fill="#1e293b" />
    </marker>
    <marker id="${dashMarkerId}" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto">
      <path d="M0,0 L0,6 L9,3 z" fill="#475569" />
    </marker>
  `;
  svg.appendChild(defs);

  const bg = document.createElementNS(svgNS, "rect");
  bg.setAttribute("width", width);
  bg.setAttribute("height", height);
  bg.setAttribute("fill", "#ffffff");
  svg.appendChild(bg);

  participants.forEach((p, idx) => {
    const x = startX + idx * colWidth;

    const line = document.createElementNS(svgNS, "line");
    line.setAttribute("x1", x);
    line.setAttribute("y1", headerY + 15);
    line.setAttribute("x2", x);
    line.setAttribute("y2", height - 25);
    line.setAttribute("stroke", "#94a3b8");
    line.setAttribute("stroke-dasharray", "5,5");
    svg.appendChild(line);

    const rect = document.createElementNS(svgNS, "rect");
    rect.setAttribute("x", x - 52);
    rect.setAttribute("y", 18);
    rect.setAttribute("width", 104);
    rect.setAttribute("height", 34);
    rect.setAttribute("rx", p.kind === "actor" ? 17 : 4);
    rect.setAttribute("fill", p.kind === "actor" ? "#eff6ff" : "#fefce8");
    rect.setAttribute("stroke", p.kind === "actor" ? "#2563eb" : "#ca8a04");
    rect.setAttribute("stroke-width", "1.5");
    svg.appendChild(rect);

    const text = document.createElementNS(svgNS, "text");
    text.setAttribute("x", x);
    text.setAttribute("y", 40);
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("font-size", "13");
    text.setAttribute("font-weight", "bold");
    text.setAttribute("fill", "#1e293b");
    text.textContent = p.label;
    svg.appendChild(text);
  });

  let curY = headerY + 45;
  const groupStack = [];

  steps.forEach((st) => {
    if (st.type === "group_start") {
      groupStack.push({ startY: curY - 12, label: st.label });
      const tag = document.createElementNS(svgNS, "text");
      tag.setAttribute("x", 24);
      tag.setAttribute("y", curY + 4);
      tag.setAttribute("font-size", "12");
      tag.setAttribute("font-weight", "bold");
      tag.setAttribute("fill", "#0f766e");
      tag.textContent = `[${st.label}]`;
      svg.appendChild(tag);
      curY += stepHeight * 0.85;
    } else if (st.type === "group_else") {
      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", 16);
      line.setAttribute("y1", curY - 10);
      line.setAttribute("x2", width - 16);
      line.setAttribute("y2", curY - 10);
      line.setAttribute("stroke", "#0d9488");
      line.setAttribute("stroke-dasharray", "4,4");
      svg.appendChild(line);

      const tag = document.createElementNS(svgNS, "text");
      tag.setAttribute("x", 24);
      tag.setAttribute("y", curY + 6);
      tag.setAttribute("font-size", "11");
      tag.setAttribute("fill", "#0f766e");
      tag.textContent = `else ${st.label}`;
      svg.appendChild(tag);
      curY += stepHeight * 0.85;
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
        svg.appendChild(box);
      }
      curY += stepHeight * 0.5;
    } else if (st.type === "destroy") {
      const idx = participantMap[st.target];
      if (idx !== undefined) {
        const x = startX + idx * colWidth;
        const cross = document.createElementNS(svgNS, "text");
        cross.setAttribute("x", x);
        cross.setAttribute("y", curY + 5);
        cross.setAttribute("text-anchor", "middle");
        cross.setAttribute("font-size", "18");
        cross.setAttribute("font-weight", "bold");
        cross.setAttribute("fill", "#dc2626");
        cross.textContent = "✕";
        svg.appendChild(cross);
      }
      curY += stepHeight * 0.75;
    } else if (st.type === "call" || st.type === "create" || st.type === "ret") {
      const sIdx = participantMap[st.src];
      const tIdx = participantMap[st.tgt];
      if (sIdx !== undefined && tIdx !== undefined) {
        const x1 = startX + sIdx * colWidth;
        const x2 = startX + tIdx * colWidth;

        const arrow = document.createElementNS(svgNS, "line");
        arrow.setAttribute("x1", x1);
        arrow.setAttribute("y1", curY);
        arrow.setAttribute("x2", x2);
        arrow.setAttribute("y2", curY);
        arrow.setAttribute("stroke", st.type === "ret" ? "#475569" : "#1e293b");
        arrow.setAttribute("stroke-width", "1.5");
        if (st.type === "ret") {
          arrow.setAttribute("stroke-dasharray", "5,3");
          arrow.setAttribute("marker-end", `url(#${dashMarkerId})`);
        } else {
          arrow.setAttribute("marker-end", `url(#${solidMarkerId})`);
        }
        svg.appendChild(arrow);

        if (st.label) {
          const lbl = document.createElementNS(svgNS, "text");
          lbl.setAttribute("x", (x1 + x2) / 2);
          lbl.setAttribute("y", curY - 6);
          lbl.setAttribute("text-anchor", "middle");
          lbl.setAttribute("font-size", "12");
          lbl.setAttribute("fill", "#0f172a");
          lbl.textContent = st.label;
          svg.appendChild(lbl);
        }
      }
      curY += stepHeight;
    }
  });

  return svg;
}
