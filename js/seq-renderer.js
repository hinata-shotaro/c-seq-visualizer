/**
 * JavaScript製 統合SVGシーケンス図レンダラー ＆ マクロ展開図レンダラー
 * - PlantUML非依存（完全ブラウザ内SVG生成）
 * - 複数変数を1枚の統合SVGに配置し、if/switch/for/while等の制御枠を横に連結
 * - 全イベント基準の統一タイムスロット座標系により、処理の前後で枠サイズを一切変えない
 * - mainスコープ変数は末尾に×（destroy）をつけず、mainの生存線と同様に終端する
 */

(function (global) {
  const SVG_NS = "http://www.w3.org/2000/svg";

  const LAYOUT = {
    TOP_PAD: 14,
    CARD_HEADER_H: 30,
    ACTOR_HEADER_H: 68,
    BODY_TOP_GAP: 18,
    SLOT_H: 32,
    BOTTOM_PAD: 34,
    MIN_LANE_GAP: 132,
    COL_SIDE_PAD: 44,
    COL_GAP: 24,
    BAR_W: 12,
    PARTICIPANT_H: 28,
    PARTICIPANT_MIN_W: 54,
  };

  const BODY_TOP =
    LAYOUT.TOP_PAD + LAYOUT.CARD_HEADER_H + LAYOUT.ACTOR_HEADER_H + LAYOUT.BODY_TOP_GAP;

  const BLOCK_STYLES = {
    if: {
      fill: "rgba(239, 246, 255, 0.48)",
      stroke: "#3b82f6",
      tabFill: "#dbeafe",
      tabText: "#1d4ed8",
      divider: "#60a5fa",
    },
    switch: {
      fill: "rgba(245, 243, 255, 0.45)",
      stroke: "#7c3aed",
      tabFill: "#ede9fe",
      tabText: "#5b21b6",
      divider: "#a78bfa",
    },
    case: {
      fill: "rgba(250, 245, 255, 0.42)",
      stroke: "#9333ea",
      tabFill: "#f3e8ff",
      tabText: "#6b21a8",
      divider: "#c084fc",
    },
    for: {
      fill: "rgba(236, 253, 245, 0.48)",
      stroke: "#059669",
      tabFill: "#d1fae5",
      tabText: "#065f46",
      divider: "#34d399",
    },
    while: {
      fill: "rgba(240, 253, 250, 0.48)",
      stroke: "#0d9488",
      tabFill: "#ccfbf1",
      tabText: "#115e59",
      divider: "#2dd4bf",
    },
    "do-while": {
      fill: "rgba(254, 249, 195, 0.35)",
      stroke: "#ca8a04",
      tabFill: "#fef08a",
      tabText: "#854d0e",
      divider: "#eab308",
    },
  };

  function el(tag, attrs = {}, textContent = null) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
    if (textContent !== null) {
      node.textContent = String(textContent);
    }
    return node;
  }

  function estimateTextWidth(text, fontSize = 12) {
    if (!text) return 0;
    let units = 0;
    for (const ch of String(text)) {
      units += ch.charCodeAt(0) > 0x7f ? 1.05 : 0.6;
    }
    return Math.ceil(units * fontSize);
  }

  function slotToY(slot) {
    return BODY_TOP + slot * LAYOUT.SLOT_H;
  }

  function getEventArrowLabels(ev) {
    const t = ev.type;
    if (t === "bind") return [`<<bind>> ${ev.tgt}`, `@${ev.tgt}`];
    if (t === "assign" || t === "compute") return [`<<${t}>> ${ev.tgt}=${ev.val}`, String(ev.val)];
    if (t === "get") return ["get", String(ev.val)];
    if (t === "scanf_input") return ["input", String(ev.val)];
    if (t === "scanf_waiting") return ["input (入力待ち...)", ""];
    if (t === "call") return [ev.lbl || "", ""];
    if (t === "func_ret") return [ev.lbl || "", ""];
    return ["", ""];
  }

  /**
   * 選択中の各変数について、全イベント基準で固定のレーン座標・カラム幅を事前計算する。
   * これにより、ステップを進めても横幅・枠幅が一切変化しない。
   */
  function computeColumnsLayout(analysisData, activeVars) {
    const events = analysisData.events || [];
    const varMetaMap = analysisData.var_meta || {};
    const columns = [];
    let cursorX = 18;

    for (const varName of activeVars) {
      const meta = varMetaMap[varName];
      if (!meta) continue;

      const actors = meta.actors || [];
      const instances = meta.instances || [];
      const relatedSet = new Set(meta.related_actors || []);
      const lanes = [];
      const laneIndexMap = new Map();

      actors.forEach((act) => {
        const idx = lanes.length;
        lanes.push({
          kind: "actor",
          key: `actor:${act.id}`,
          id: act.id,
          displayName: act.display_name,
          isMain: act.is_main,
          isUser: act.is_user,
        });
        laneIndexMap.set(`actor:${act.id}`, idx);
      });

      instances.forEach((inst) => {
        const idx = lanes.length;
        lanes.push({
          kind: "participant",
          key: `var:${inst.id}`,
          id: inst.id,
          displayName: inst.name,
          owner: inst.owner,
          isMainScope: inst.is_main_scope,
          bindEventIdx: inst.bind_event_idx,
          destroyEventIdx: inst.destroy_event_idx,
        });
        laneIndexMap.set(`var:${inst.id}`, idx);
      });

      const defaultVarKey =
        instances.length > 0 ? `var:${instances[instances.length - 1].id}` : "actor:main";

      // 隣接レーン間の必要最小幅を全イベントから事前計算
      const gaps = new Array(Math.max(0, lanes.length - 1)).fill(LAYOUT.MIN_LANE_GAP);

      const ensureSpan = (idxA, idxB, textPx) => {
        if (idxA === undefined || idxB === undefined || idxA === idxB) return;
        const lo = Math.min(idxA, idxB);
        const hi = Math.max(idxA, idxB);
        const needed = textPx + 36;
        let current = 0;
        for (let i = lo; i < hi; i++) current += gaps[i];
        if (current < needed) {
          const addPerGap = Math.ceil((needed - current) / (hi - lo));
          for (let i = lo; i < hi; i++) gaps[i] += addPerGap;
        }
      };

      // ラベル幅から必要スパンを算出
      for (const ev of events) {
        const t = ev.type;
        const [reqLbl, resLbl] = getEventArrowLabels(ev);
        const maxPx = Math.max(estimateTextWidth(reqLbl, 12), estimateTextWidth(resLbl, 12));

        if (t === "call" || t === "func_ret") {
          if (relatedSet.has(ev.src) && relatedSet.has(ev.tgt)) {
            ensureSpan(laneIndexMap.get(`actor:${ev.src}`), laneIndexMap.get(`actor:${ev.tgt}`), maxPx);
          }
        } else if (t === "scanf_input" || t === "scanf_waiting") {
          if (ev.tgt === varName) {
            ensureSpan(laneIndexMap.get(`actor:${ev.src}`), laneIndexMap.get("actor:user"), maxPx);
          }
        } else if (t === "bind" || t === "assign" || t === "compute" || t === "get") {
          if (ev.tgt === varName) {
            const vKey = ev.var_inst_id ? `var:${ev.var_inst_id}` : defaultVarKey;
            ensureSpan(laneIndexMap.get(`actor:${ev.src}`), laneIndexMap.get(vKey), maxPx);
          }
        }
      }

      // ヘッダ名の重なりも防止
      for (let i = 0; i < lanes.length - 1; i++) {
        const w1 = estimateTextWidth(lanes[i].displayName, 12) + 28;
        const w2 = estimateTextWidth(lanes[i + 1].displayName, 12) + 28;
        const minHeadGap = Math.ceil((w1 + w2) / 2) + 18;
        if (gaps[i] < minHeadGap) gaps[i] = minHeadGap;
      }

      const relX = [LAYOUT.COL_SIDE_PAD];
      for (let i = 0; i < gaps.length; i++) {
        relX.push(relX[i] + gaps[i]);
      }

      const lastLaneNameW =
        lanes.length > 0 ? Math.max(LAYOUT.PARTICIPANT_MIN_W, estimateTextWidth(lanes[lanes.length - 1].displayName, 12) + 26) : 60;
      const colWidth = Math.max(
        210,
        (relX[relX.length - 1] || LAYOUT.COL_SIDE_PAD) + Math.ceil(lastLaneNameW / 2) + 26
      );

      lanes.forEach((lane, i) => {
        lane.x = cursorX + relX[i];
      });

      columns.push({
        varName,
        x: cursorX,
        width: colWidth,
        lanes,
        laneIndexMap,
        relatedSet,
        defaultVarKey,
      });

      cursorX += colWidth + LAYOUT.COL_GAP;
    }

    const totalWidth = Math.max(320, cursorX - LAYOUT.COL_GAP + 18);
    return { columns, totalWidth };
  }

  /**
   * UMLの人型アクタアイコン＋名前を描画
   */
  function drawActorHeader(parent, x, topY, label, isUser, isMain) {
    const g = el("g", { class: "uml-actor" });
    const stroke = isUser ? "#d97706" : isMain ? "#1e293b" : "#0369a1";
    const fill = isUser ? "#fef3c7" : isMain ? "#e2e8f0" : "#e0f2fe";

    // 頭
    g.appendChild(
      el("circle", {
        cx: x,
        cy: topY + 12,
        r: 8,
        fill,
        stroke,
        "stroke-width": 1.8,
      })
    );
    // 胴体
    g.appendChild(
      el("line", {
        x1: x,
        y1: topY + 20,
        x2: x,
        y2: topY + 35,
        stroke,
        "stroke-width": 1.8,
      })
    );
    // 腕
    g.appendChild(
      el("line", {
        x1: x - 11,
        y1: topY + 26,
        x2: x + 11,
        y2: topY + 26,
        stroke,
        "stroke-width": 1.8,
      })
    );
    // 脚
    g.appendChild(
      el("line", {
        x1: x,
        y1: topY + 35,
        x2: x - 9,
        y2: topY + 46,
        stroke,
        "stroke-width": 1.8,
      })
    );
    g.appendChild(
      el("line", {
        x1: x,
        y1: topY + 35,
        x2: x + 9,
        y2: topY + 46,
        stroke,
        "stroke-width": 1.8,
      })
    );
    // 名前
    g.appendChild(
      el(
        "text",
        {
          x,
          y: topY + 61,
          "text-anchor": "middle",
          class: "uml-actor-label",
          fill: "#0f172a",
        },
        label
      )
    );
    parent.appendChild(g);
  }

  /**
   * participant（変数ボックス）を宣言位置に描画
   */
  function drawParticipantBox(parent, x, centerY, label, isMainScope) {
    const w = Math.max(LAYOUT.PARTICIPANT_MIN_W, estimateTextWidth(label, 12) + 22);
    const h = LAYOUT.PARTICIPANT_H;
    const g = el("g", { class: "uml-participant" });
    g.appendChild(
      el("rect", {
        x: x - w / 2,
        y: centerY - h / 2,
        width: w,
        height: h,
        rx: 4,
        fill: isMainScope ? "#eff6ff" : "#faf5ff",
        stroke: isMainScope ? "#2563eb" : "#7c3aed",
        "stroke-width": 1.7,
      })
    );
    g.appendChild(
      el(
        "text",
        {
          x,
          y: centerY + 4,
          "text-anchor": "middle",
          class: "uml-participant-label",
          fill: "#0f172a",
        },
        label
      )
    );
    parent.appendChild(g);
    return { w, h };
  }

  /**
   * 矢印（実線 -> または 破線 <--）とラベルを描画
   */
  function drawArrow(parent, x1, x2, y, label, opts = {}) {
    const {
      dashed = false,
      color = "#1e293b",
      highlight = false,
      labelBelow = false,
      targetBoxHalfW = 0,
      stepEventIdx = null,
    } = opts;

    const dir = x2 >= x1 ? 1 : -1;
    const adjX1 = x1 + dir * (LAYOUT.BAR_W / 2);
    const adjX2 = x2 - dir * (targetBoxHalfW > 0 ? targetBoxHalfW + 2 : LAYOUT.BAR_W / 2);

    const g = el("g", {
      class: `uml-arrow${highlight ? " is-current" : ""}`,
      "data-event-idx": stepEventIdx !== null ? stepEventIdx : undefined,
    });

    const lineAttrs = {
      x1: adjX1,
      y1: y,
      x2: adjX2,
      y2: y,
      stroke: highlight ? "#b45309" : color,
      "stroke-width": highlight ? 2.1 : 1.5,
      "marker-end": highlight
        ? "url(#arrow-head-highlight)"
        : dashed
          ? "url(#arrow-head-dashed)"
          : "url(#arrow-head-solid)",
    };
    if (dashed) {
      lineAttrs["stroke-dasharray"] = "5,3";
    }
    g.appendChild(el("line", lineAttrs));

    if (label !== undefined && label !== null && String(label) !== "") {
      const midX = (adjX1 + adjX2) / 2;
      const textY = labelBelow ? y + 13 : y - 5;
      const textW = estimateTextWidth(label, 11.5) + 8;

      // ライフライン線と文字が重ならないように白い背景ピルを敷く
      g.appendChild(
        el("rect", {
          x: midX - textW / 2,
          y: textY - 11,
          width: textW,
          height: 14,
          rx: 3,
          fill: highlight ? "#fef9c3" : "rgba(255,255,255,0.92)",
        })
      );
      g.appendChild(
        el(
          "text",
          {
            x: midX,
            y: textY,
            "text-anchor": "middle",
            class: "uml-msg-label",
            fill: highlight ? "#92400e" : "#0f172a",
          },
          label
        )
      );
    }

    parent.appendChild(g);
  }

  /**
   * 破棄（×）マークを描画（サブ関数のローカル変数終了時のみ使用）
   */
  function drawDestroyCross(parent, x, y, highlight = false) {
    const r = 8;
    const stroke = highlight ? "#dc2626" : "#b91c1c";
    const g = el("g", { class: "uml-destroy" });
    g.appendChild(
      el("line", {
        x1: x - r,
        y1: y - r,
        x2: x + r,
        y2: y + r,
        stroke,
        "stroke-width": 2.4,
        "stroke-linecap": "round",
      })
    );
    g.appendChild(
      el("line", {
        x1: x + r,
        y1: y - r,
        x2: x - r,
        y2: y + r,
        stroke,
        "stroke-width": 2.4,
        "stroke-linecap": "round",
      })
    );
    parent.appendChild(g);
  }

  /**
   * 横断連結された制御構造枠（if / switch / case / for / while / do-while）を描画
   * 枠の大きさは analysisData.blocks に事前確定された start_slot〜end_slot を使うため、
   * 処理の前後で縦幅・横幅ともに一切変わらない。
   */
  function drawConnectedBlocks(blocksLayer, analysisData, columns, visibleEndEventIdx) {
    if (columns.length === 0) return 0;

    const firstCol = columns[0];
    const lastCol = columns[columns.length - 1];
    const outerLeft = firstCol.x + 8;
    const outerRight = lastCol.x + lastCol.width - 8;

    let maxVisibleBlockBottom = BODY_TOP;
    const blocks = analysisData.blocks || [];

    for (const blk of blocks) {
      if (blk.start_event_idx >= visibleEndEventIdx) continue;

      const style = BLOCK_STYLES[blk.kind] || BLOCK_STYLES.if;
      const inset = Math.min(blk.depth, 5) * 7;
      const bx = outerLeft + inset;
      const bw = Math.max(120, outerRight - outerLeft - inset * 2);
      const byTop = slotToY(blk.start_slot) - 10;
      const byBottom = slotToY(blk.end_slot);
      const bh = Math.max(36, byBottom - byTop);

      if (byBottom > maxVisibleBlockBottom) {
        maxVisibleBlockBottom = byBottom;
      }

      const g = el("g", { class: `uml-group-frame uml-group-${blk.kind}` });

      // 背景塗りつぶし
      g.appendChild(
        el("rect", {
          x: bx,
          y: byTop,
          width: bw,
          height: bh,
          rx: 4,
          fill: style.fill,
          stroke: blk.closed ? style.stroke : "none",
          "stroke-width": 1.6,
        })
      );

      // 未閉鎖ブロック（ループ内scanf待ち等）は上・左・右を実線、下端を破線で表現
      if (!blk.closed) {
        g.appendChild(
          el("path", {
            d: `M ${bx} ${byBottom} L ${bx} ${byTop} L ${bx + bw} ${byTop} L ${bx + bw} ${byBottom}`,
            fill: "none",
            stroke: style.stroke,
            "stroke-width": 1.6,
          })
        );
        g.appendChild(
          el("line", {
            x1: bx,
            y1: byBottom,
            x2: bx + bw,
            y2: byBottom,
            stroke: style.stroke,
            "stroke-width": 1.6,
            "stroke-dasharray": "6,4",
          })
        );
      }

      // 左上UML五角形タブ
      const tabLabel = `${blk.kind} [${blk.label}]`;
      const tabW = Math.min(bw - 16, Math.max(76, estimateTextWidth(tabLabel, 11.5) + 24));
      const tabH = 22;
      const cut = 8;
      const tabPath = [
        `M ${bx} ${byTop}`,
        `L ${bx + tabW} ${byTop}`,
        `L ${bx + tabW} ${byTop + tabH - cut}`,
        `L ${bx + tabW - cut} ${byTop + tabH}`,
        `L ${bx} ${byTop + tabH}`,
        "Z",
      ].join(" ");

      g.appendChild(
        el("path", {
          d: tabPath,
          fill: style.tabFill,
          stroke: style.stroke,
          "stroke-width": 1.4,
        })
      );
      g.appendChild(
        el(
          "text",
          {
            x: bx + 9,
            y: byTop + 15,
            class: "uml-group-tab-text",
            fill: style.tabText,
          },
          tabLabel
        )
      );

      // else / else-if 横断破線仕切り
      for (const div of blk.dividers || []) {
        if (div.event_idx >= visibleEndEventIdx) continue;
        const dy = slotToY(div.slot) - 6;
        g.appendChild(
          el("line", {
            x1: bx,
            y1: dy,
            x2: bx + bw,
            y2: dy,
            stroke: style.divider,
            "stroke-width": 1.4,
            "stroke-dasharray": "6,4",
          })
        );
        const dLbl = `[${div.label}]`;
        const dW = estimateTextWidth(dLbl, 11) + 12;
        g.appendChild(
          el("rect", {
            x: bx + 10,
            y: dy + 3,
            width: dW,
            height: 16,
            rx: 3,
            fill: "rgba(255,255,255,0.9)",
          })
        );
        g.appendChild(
          el(
            "text",
            {
              x: bx + 16,
              y: dy + 14,
              class: "uml-group-divider-text",
              fill: style.tabText,
            },
            dLbl
          )
        );
      }

      blocksLayer.appendChild(g);
    }

    return maxVisibleBlockBottom;
  }

  /**
   * 統合SVGシーケンス図を生成して返す
   */
  function renderSequenceSvg(analysisData, activeVars, stepObj, options = {}) {
    const events = analysisData.events || [];
    const totalSlots = analysisData.total_slots || 2;
    const visibleEndIdx = stepObj ? stepObj.end_event_idx : events.length;
    const currentStartIdx = stepObj ? stepObj.start_event_idx : -1;

    const { columns, totalWidth } = computeColumnsLayout(analysisData, activeVars);
    const totalHeight = Math.ceil(BODY_TOP + totalSlots * LAYOUT.SLOT_H + LAYOUT.BOTTOM_PAD);

    const svg = el("svg", {
      xmlns: SVG_NS,
      width: totalWidth,
      height: totalHeight,
      viewBox: `0 0 ${totalWidth} ${totalHeight}`,
      class: "unified-seq-svg",
    });

    // 矢印マーカー定義
    const defs = el("defs");
    const addMarker = (id, color) => {
      const m = el("marker", {
        id,
        viewBox: "0 0 10 10",
        refX: 9,
        refY: 5,
        markerWidth: 7,
        markerHeight: 7,
        orient: "auto-start-reverse",
      });
      m.appendChild(el("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: color }));
      defs.appendChild(m);
    };
    addMarker("arrow-head-solid", "#1e293b");
    addMarker("arrow-head-dashed", "#475569");
    addMarker("arrow-head-highlight", "#b45309");
    svg.appendChild(defs);

    // レイヤー順: 1.カラム背景 -> 2.現在ステップ帯 -> 3.横断連結制御枠 -> 4.ライフライン/活性化バー -> 5.ヘッダ/participant -> 6.矢印/×
    const colBgLayer = el("g", { class: "layer-columns-bg" });
    const stepHighlightLayer = el("g", { class: "layer-step-highlight" });
    const blocksLayer = el("g", { class: "layer-blocks" });
    const lifelinesLayer = el("g", { class: "layer-lifelines" });
    const headersLayer = el("g", { class: "layer-headers" });
    const arrowsLayer = el("g", { class: "layer-arrows" });

    svg.appendChild(colBgLayer);
    svg.appendChild(stepHighlightLayer);
    svg.appendChild(blocksLayer);
    svg.appendChild(lifelinesLayer);
    svg.appendChild(headersLayer);
    svg.appendChild(arrowsLayer);

    // 1. 変数ごとのカラム背景カード（固定幅・固定高さ）
    for (const col of columns) {
      colBgLayer.appendChild(
        el("rect", {
          x: col.x,
          y: LAYOUT.TOP_PAD,
          width: col.width,
          height: totalHeight - LAYOUT.TOP_PAD - 12,
          rx: 8,
          fill: "#ffffff",
          stroke: "#cbd5e1",
          "stroke-width": 1.2,
        })
      );
      // ヘッダ帯
      colBgLayer.appendChild(
        el("path", {
          d: `M ${col.x} ${LAYOUT.TOP_PAD + 8} Q ${col.x} ${LAYOUT.TOP_PAD} ${col.x + 8} ${LAYOUT.TOP_PAD} L ${col.x + col.width - 8} ${LAYOUT.TOP_PAD} Q ${col.x + col.width} ${LAYOUT.TOP_PAD} ${col.x + col.width} ${LAYOUT.TOP_PAD + 8} L ${col.x + col.width} ${LAYOUT.TOP_PAD + LAYOUT.CARD_HEADER_H} L ${col.x} ${LAYOUT.TOP_PAD + LAYOUT.CARD_HEADER_H} Z`,
          fill: "#f1f5f9",
        })
      );
      colBgLayer.appendChild(
        el("line", {
          x1: col.x,
          y1: LAYOUT.TOP_PAD + LAYOUT.CARD_HEADER_H,
          x2: col.x + col.width,
          y2: LAYOUT.TOP_PAD + LAYOUT.CARD_HEADER_H,
          stroke: "#e2e8f0",
          "stroke-width": 1,
        })
      );
      headersLayer.appendChild(
        el(
          "text",
          {
            x: col.x + 12,
            y: LAYOUT.TOP_PAD + 20,
            class: "uml-col-title",
            fill: "#1e293b",
          },
          `変数: ${col.varName}`
        )
      );
    }

    // 2. 現在ステップで実行されたイベント範囲のハイライト帯
    if (stepObj && currentStartIdx < visibleEndIdx && columns.length > 0) {
      let minSlot = Infinity;
      let maxSlot = -Infinity;
      for (let i = currentStartIdx; i < visibleEndIdx; i++) {
        const ev = events[i];
        if (!ev) continue;
        if (["if_end", "case_end", "switch_end", "loop_end", "main_end"].includes(ev.type)) continue;
        if (ev.slot_start !== undefined) minSlot = Math.min(minSlot, ev.slot_start);
        if (ev.slot_end !== undefined) maxSlot = Math.max(maxSlot, ev.slot_end);
      }
      if (minSlot !== Infinity) {
        const hy1 = slotToY(minSlot) - 14;
        const hy2 = slotToY(maxSlot) + 16;
        const leftX = columns[0].x + 2;
        const rightX = columns[columns.length - 1].x + columns[columns.length - 1].width - 2;
        stepHighlightLayer.appendChild(
          el("rect", {
            x: leftX,
            y: hy1,
            width: rightX - leftX,
            height: Math.max(24, hy2 - hy1),
            rx: 4,
            fill: stepObj.is_waiting_input ? "rgba(254, 243, 199, 0.72)" : "rgba(254, 249, 195, 0.55)",
          })
        );
      }
    }

    // 3. 横断連結された制御構造枠を描画
    const maxVisibleBlockBottom = drawConnectedBlocks(
      blocksLayer,
      analysisData,
      columns,
      visibleEndIdx
    );

    // 現在の進行下端Y座標を算出（main生存線およびmain変数の終端を揃える基準）
    let maxVisibleEventSlot = 0;
    let reachedMainEnd = false;
    let mainEndSlot = null;
    for (let i = 0; i < visibleEndIdx; i++) {
      const ev = events[i];
      if (!ev) continue;
      if (ev.slot_end !== undefined && ev.slot_end > maxVisibleEventSlot) {
        maxVisibleEventSlot = ev.slot_end;
      }
      if (ev.type === "main_end") {
        reachedMainEnd = true;
        mainEndSlot = ev.slot_start;
      }
    }

    const activeBottomY = reachedMainEnd
      ? Math.max(slotToY(mainEndSlot), maxVisibleBlockBottom + 10)
      : Math.max(BODY_TOP + 22, slotToY(maxVisibleEventSlot) + 16);

    const lifelineBottomY = Math.max(activeBottomY, maxVisibleBlockBottom + 12);

    // 4 & 5 & 6. 各変数カラムのアクタ・変数・ライフライン・活性化バー・矢印を描画
    const actorHeaderTop = LAYOUT.TOP_PAD + LAYOUT.CARD_HEADER_H + 6;
    const lifelineTopY = actorHeaderTop + LAYOUT.ACTOR_HEADER_H;

    for (const col of columns) {
      const varName = col.varName;

      // アクターのヘッダ描画と、区間トラッキング準備
      const actorIntervals = new Map(); // laneKey -> [{startY, endY, isWaiting}]
      const activeActorStart = new Map();
      const varState = new Map(); // laneKey -> {boundY, activeStartY, intervals: [], destroyedY}

      for (const lane of col.lanes) {
        if (lane.kind === "actor") {
          drawActorHeader(headersLayer, lane.x, actorHeaderTop, lane.displayName, lane.isUser, lane.isMain);
          actorIntervals.set(lane.key, []);
          if (lane.isMain) {
            activeActorStart.set(lane.key, BODY_TOP - 8);
          }
        } else {
          varState.set(lane.key, {
            boundY: null,
            activeStartY: null,
            intervals: [],
            destroyedY: null,
            boxHalfW: 28,
          });
        }
      }

      // イベント走査（0 .. visibleEndIdx - 1）
      for (let i = 0; i < visibleEndIdx; i++) {
        const ev = events[i];
        if (!ev) continue;
        const isCurrent = i >= currentStartIdx && i < visibleEndIdx;
        const t = ev.type;
        const y1 = slotToY(ev.slot_start);
        const y2 = slotToY(ev.slot_end);

        if (t === "call") {
          if (col.relatedSet.has(ev.src) && col.relatedSet.has(ev.tgt)) {
            const srcLane = col.lanes[col.laneIndexMap.get(`actor:${ev.src}`)];
            const tgtLane = col.lanes[col.laneIndexMap.get(`actor:${ev.tgt}`)];
            if (srcLane && tgtLane) {
              activeActorStart.set(tgtLane.key, y1);
              drawArrow(arrowsLayer, srcLane.x, tgtLane.x, y1, ev.lbl || "", {
                color: "#0369a1",
                highlight: isCurrent,
                stepEventIdx: i,
              });
            }
          }
        } else if (t === "func_ret") {
          if (col.relatedSet.has(ev.src) && col.relatedSet.has(ev.tgt)) {
            const srcLane = col.lanes[col.laneIndexMap.get(`actor:${ev.src}`)];
            const tgtLane = col.lanes[col.laneIndexMap.get(`actor:${ev.tgt}`)];
            if (srcLane && tgtLane) {
              const stY = activeActorStart.get(srcLane.key);
              if (stY !== undefined) {
                actorIntervals.get(srcLane.key).push({ startY: stY, endY: y1 });
                activeActorStart.delete(srcLane.key);
              }
              drawArrow(arrowsLayer, srcLane.x, tgtLane.x, y1, ev.lbl || "", {
                dashed: true,
                color: "#0369a1",
                highlight: isCurrent,
                stepEventIdx: i,
              });
            }
          }
        } else if (t === "scanf_waiting") {
          if (ev.tgt === varName) {
            const srcLane = col.lanes[col.laneIndexMap.get(`actor:${ev.src}`)];
            const userLane = col.lanes[col.laneIndexMap.get("actor:user")];
            if (srcLane && userLane) {
              activeActorStart.set(userLane.key, y1);
              drawArrow(arrowsLayer, srcLane.x, userLane.x, y1, "input", {
                color: "#d97706",
                highlight: true,
                stepEventIdx: i,
              });
              // 入力待ちインジケータ
              const waitBadgeX = userLane.x;
              const waitBadgeY = y1 + 22;
              arrowsLayer.appendChild(
                el("rect", {
                  x: waitBadgeX - 38,
                  y: waitBadgeY - 10,
                  width: 76,
                  height: 18,
                  rx: 9,
                  fill: "#fef3c7",
                  stroke: "#f59e0b",
                  "stroke-width": 1.3,
                  class: "uml-waiting-pulse",
                })
              );
              arrowsLayer.appendChild(
                el(
                  "text",
                  {
                    x: waitBadgeX,
                    y: waitBadgeY + 3,
                    "text-anchor": "middle",
                    class: "uml-waiting-text",
                    fill: "#b45309",
                  },
                  "入力待ち..."
                )
              );
            }
          }
        } else if (t === "scanf_input") {
          if (ev.tgt === varName) {
            const srcLane = col.lanes[col.laneIndexMap.get(`actor:${ev.src}`)];
            const userLane = col.lanes[col.laneIndexMap.get("actor:user")];
            if (srcLane && userLane) {
              actorIntervals.get(userLane.key).push({ startY: y1, endY: y2 });
              drawArrow(arrowsLayer, srcLane.x, userLane.x, y1, "input", {
                color: "#d97706",
                highlight: isCurrent,
                stepEventIdx: i,
              });
              drawArrow(arrowsLayer, userLane.x, srcLane.x, y2, String(ev.val), {
                dashed: true,
                color: "#d97706",
                highlight: isCurrent,
                stepEventIdx: i,
              });
            }
          }
        } else if (t === "bind") {
          if (ev.tgt === varName) {
            const srcLane = col.lanes[col.laneIndexMap.get(`actor:${ev.src}`)];
            const vKey = ev.var_inst_id ? `var:${ev.var_inst_id}` : col.defaultVarKey;
            const vLane = col.lanes[col.laneIndexMap.get(vKey)];
            if (srcLane && vLane) {
              const st = varState.get(vKey);
              const boxDims = drawParticipantBox(headersLayer, vLane.x, y1, vLane.displayName, vLane.isMainScope);
              st.boundY = y1;
              st.boxHalfW = boxDims.w / 2;
              drawArrow(arrowsLayer, srcLane.x, vLane.x, y1, `<<bind>> ${varName}`, {
                color: "#2563eb",
                highlight: isCurrent,
                targetBoxHalfW: st.boxHalfW,
                stepEventIdx: i,
              });
              drawArrow(arrowsLayer, vLane.x, srcLane.x, y2, `@${varName}`, {
                dashed: true,
                color: "#475569",
                highlight: isCurrent,
                stepEventIdx: i,
              });
            }
          }
        } else if (t === "assign" || t === "compute") {
          if (ev.tgt === varName) {
            const srcLane = col.lanes[col.laneIndexMap.get(`actor:${ev.src}`)];
            const vKey = ev.var_inst_id ? `var:${ev.var_inst_id}` : col.defaultVarKey;
            const vLane = col.lanes[col.laneIndexMap.get(vKey)];
            if (srcLane && vLane) {
              const st = varState.get(vKey);
              if (st.boundY === null) {
                const boxDims = drawParticipantBox(headersLayer, vLane.x, y1 - 14, vLane.displayName, vLane.isMainScope);
                st.boundY = y1 - 14;
                st.boxHalfW = boxDims.w / 2;
              }
              if (st.activeStartY === null) {
                st.activeStartY = y1;
              }
              drawArrow(arrowsLayer, srcLane.x, vLane.x, y1, `<<${t}>> ${varName}=${ev.val}`, {
                color: t === "compute" ? "#059669" : "#1e293b",
                highlight: isCurrent,
                stepEventIdx: i,
              });
              drawArrow(arrowsLayer, vLane.x, srcLane.x, y2, String(ev.val), {
                dashed: true,
                color: "#475569",
                highlight: isCurrent,
                stepEventIdx: i,
              });
            }
          }
        } else if (t === "get") {
          if (ev.tgt === varName) {
            const srcLane = col.lanes[col.laneIndexMap.get(`actor:${ev.src}`)];
            const vKey = ev.var_inst_id ? `var:${ev.var_inst_id}` : col.defaultVarKey;
            const vLane = col.lanes[col.laneIndexMap.get(vKey)];
            if (srcLane && vLane) {
              drawArrow(arrowsLayer, srcLane.x, vLane.x, y1, "get", {
                color: "#475569",
                highlight: isCurrent,
                stepEventIdx: i,
              });
              drawArrow(arrowsLayer, vLane.x, srcLane.x, y2, String(ev.val), {
                dashed: true,
                color: "#475569",
                highlight: isCurrent,
                stepEventIdx: i,
              });
            }
          }
        } else if (t === "destroy") {
          // サブ関数のローカル変数のみ destroy（×）を描画する（mainスコープ変数は×をつけない）
          if (ev.tgt === varName && !ev.is_main_scope) {
            const vKey = ev.var_inst_id ? `var:${ev.var_inst_id}` : col.defaultVarKey;
            const vLane = col.lanes[col.laneIndexMap.get(vKey)];
            if (vLane) {
              const st = varState.get(vKey);
              if (st.activeStartY !== null) {
                st.intervals.push({ startY: st.activeStartY, endY: y1 });
                st.activeStartY = null;
              }
              st.destroyedY = y1;
              drawDestroyCross(arrowsLayer, vLane.x, y1, isCurrent);
            }
          }
        }
      }

      // ライフライン＆活性化バーを一括描画
      for (const lane of col.lanes) {
        if (lane.kind === "actor") {
          // アクターの点線ライフライン
          lifelinesLayer.appendChild(
            el("line", {
              x1: lane.x,
              y1: lifelineTopY,
              x2: lane.x,
              y2: lifelineBottomY,
              stroke: "#94a3b8",
              "stroke-width": 1.4,
              "stroke-dasharray": "5,4",
            })
          );

          // 未終了の活性化バーを現在の進行下端（activeBottomY）まで伸ばす
          const intervals = [...(actorIntervals.get(lane.key) || [])];
          if (activeActorStart.has(lane.key)) {
            intervals.push({
              startY: activeActorStart.get(lane.key),
              endY: activeBottomY,
              isWaiting: lane.isUser && Boolean(stepObj && stepObj.is_waiting_input),
            });
          }

          for (const iv of intervals) {
            const barH = Math.max(12, iv.endY - iv.startY);
            lifelinesLayer.appendChild(
              el("rect", {
                x: lane.x - LAYOUT.BAR_W / 2,
                y: iv.startY,
                width: LAYOUT.BAR_W,
                height: barH,
                rx: 2,
                fill: iv.isWaiting
                  ? "#fde68a"
                  : lane.isUser
                    ? "#fef3c7"
                    : lane.isMain
                      ? "#dbeafe"
                      : "#e0f2fe",
                stroke: iv.isWaiting
                  ? "#d97706"
                  : lane.isUser
                    ? "#d97706"
                    : lane.isMain
                      ? "#2563eb"
                      : "#0284c7",
                "stroke-width": 1.3,
              })
            );
          }
        } else {
          // 変数（participant）のライフラインと活性化バー
          const st = varState.get(lane.key);
          if (st.boundY === null) continue;

          const startLineY = st.boundY + LAYOUT.PARTICIPANT_H / 2;
          // main変数は×をつけず、mainの生存線と全く同じ下端（lifelineBottomY / activeBottomY）まで伸ばす
          const endLineY = st.destroyedY !== null ? st.destroyedY : lifelineBottomY;

          if (endLineY > startLineY) {
            lifelinesLayer.appendChild(
              el("line", {
                x1: lane.x,
                y1: startLineY,
                x2: lane.x,
                y2: endLineY,
                stroke: "#94a3b8",
                "stroke-width": 1.4,
                "stroke-dasharray": "5,4",
              })
            );
          }

          const intervals = [...st.intervals];
          if (st.activeStartY !== null) {
            intervals.push({
              startY: st.activeStartY,
              endY: st.destroyedY !== null ? st.destroyedY : activeBottomY,
            });
          }

          for (const iv of intervals) {
            const barH = Math.max(12, iv.endY - iv.startY);
            lifelinesLayer.appendChild(
              el("rect", {
                x: lane.x - LAYOUT.BAR_W / 2,
                y: iv.startY,
                width: LAYOUT.BAR_W,
                height: barH,
                rx: 2,
                fill: lane.isMainScope ? "#dcfce7" : "#f3e8ff",
                stroke: lane.isMainScope ? "#16a34a" : "#7c3aed",
                "stroke-width": 1.3,
              })
            );
          }
        }
      }
    }

    // 矢印クリックで該当ステップへジャンプできるイベントフック
    if (typeof options.onEventClick === "function") {
      arrowsLayer.style.cursor = "pointer";
      arrowsLayer.addEventListener("click", (e) => {
        const g = e.target.closest("[data-event-idx]");
        if (!g) return;
        const evIdx = Number(g.getAttribute("data-event-idx"));
        if (!Number.isNaN(evIdx)) {
          options.onEventClick(evIdx);
        }
      });
    }

    return svg;
  }

  /**
   * マクロ展開図（プリプロセス置換ビジュアライザ）をDOM要素として生成する
   */
  function renderMacroDiagram(macroInfo, allMacros = [], options = {}) {
    const container = document.createElement("div");
    container.className = "macro-diagram-panel";

    if (!macroInfo && (!allMacros || allMacros.length === 0)) {
      container.innerHTML =
        '<div class="placeholder-text">このソースコードに #define マクロは定義されていません。</div>';
      return container;
    }

    // 上部バッジ
    const topBar = document.createElement("div");
    topBar.className = "macro-phase-banner";
    topBar.innerHTML =
      '<span class="macro-phase-tag">プリプロセス（翻訳フェーズ4）</span>' +
      '<span class="macro-phase-note">#define マクロは実行前のテキスト置換であり、メモリ（ライフライン）は確保されません</span>';
    container.appendChild(topBar);

    // 現在ステップのマクロ展開SVGカード
    if (macroInfo && macroInfo.items && macroInfo.items.length > 0) {
      const items = macroInfo.items;
      const defTexts = items.map((it) => {
        const sig = it.is_func ? `${it.name}(${it.params.join(", ")})` : it.name;
        return `${it.def_line}行目:  #define  ${sig}  →  ${it.replacement}`;
      });
      const longestTextPx = Math.max(
        estimateTextWidth(macroInfo.raw_line.trim(), 13),
        estimateTextWidth(macroInfo.expanded_line.trim(), 13.5),
        ...defTexts.map((t) => estimateTextWidth(t, 13))
      );
      const svgW = Math.max(540, longestTextPx + 76);
      const defBoxH = 26 + items.length * 24 + 10;
      const arrowY1 = 16 + defBoxH;
      const arrowY2 = arrowY1 + 48;
      const beforeBoxY = arrowY2;
      const afterBoxY = beforeBoxY + 64;
      const svgH = afterBoxY + 66;

      const svg = el("svg", {
        xmlns: SVG_NS,
        viewBox: `0 0 ${svgW} ${svgH}`,
        width: svgW,
        height: svgH,
        class: "macro-svg-card",
      });

      const defs = el("defs");
      const m = el("marker", {
        id: "macro-arrow-head",
        viewBox: "0 0 10 10",
        refX: 9,
        refY: 5,
        markerWidth: 8,
        markerHeight: 8,
        orient: "auto",
      });
      m.appendChild(el("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: "#7c3aed" }));
      defs.appendChild(m);
      svg.appendChild(defs);

      // 1. #define 定義ボックス
      svg.appendChild(
        el("rect", {
          x: 16,
          y: 12,
          width: svgW - 32,
          height: defBoxH,
          rx: 8,
          fill: "#f5f3ff",
          stroke: "#7c3aed",
          "stroke-width": 1.6,
        })
      );
      svg.appendChild(
        el(
          "text",
          { x: 28, y: 31, class: "macro-svg-heading", fill: "#5b21b6" },
          "① マクロ定義（#define）"
        )
      );

      items.forEach((it, idx) => {
        const y = 54 + idx * 24;
        const sig = it.is_func ? `${it.name}(${it.params.join(", ")})` : it.name;
        svg.appendChild(
          el(
            "text",
            { x: 32, y, class: "macro-svg-code", fill: "#1e293b" },
            `${it.def_line}行目:  #define  ${sig}  →  ${it.replacement}`
          )
        );
      });

      // 2. テキスト置換矢印
      svg.appendChild(
        el("line", {
          x1: svgW / 2,
          y1: arrowY1 + 2,
          x2: svgW / 2,
          y2: arrowY2 - 6,
          stroke: "#7c3aed",
          "stroke-width": 2.4,
          "marker-end": "url(#macro-arrow-head)",
        })
      );
      svg.appendChild(
        el("rect", {
          x: svgW / 2 + 12,
          y: arrowY1 + 12,
          width: 176,
          height: 22,
          rx: 11,
          fill: "#ede9fe",
          stroke: "#c4b5fd",
        })
      );
      svg.appendChild(
        el(
          "text",
          {
            x: svgW / 2 + 100,
            y: arrowY1 + 27,
            "text-anchor": "middle",
            class: "macro-svg-pill",
            fill: "#5b21b6",
          },
          "コンパイル前に文字列を置換"
        )
      );

      // 3. 置換前のソース行
      svg.appendChild(
        el("rect", {
          x: 16,
          y: beforeBoxY,
          width: svgW - 32,
          height: 48,
          rx: 8,
          fill: "#fff7ed",
          stroke: "#ea580c",
          "stroke-width": 1.4,
        })
      );
      svg.appendChild(
        el(
          "text",
          { x: 28, y: beforeBoxY + 17, class: "macro-svg-sub", fill: "#c2410c" },
          `② 置換前のソースコード（${macroInfo.line}行目）`
        )
      );
      svg.appendChild(
        el(
          "text",
          { x: 32, y: beforeBoxY + 37, class: "macro-svg-code", fill: "#1e293b" },
          macroInfo.raw_line.trim()
        )
      );

      // 矢印（置換前 -> 置換後）
      svg.appendChild(
        el("line", {
          x1: svgW / 2,
          y1: beforeBoxY + 48,
          x2: svgW / 2,
          y2: afterBoxY - 4,
          stroke: "#16a34a",
          "stroke-width": 2,
        })
      );

      // 4. 置換後のソース行
      svg.appendChild(
        el("rect", {
          x: 16,
          y: afterBoxY,
          width: svgW - 32,
          height: 50,
          rx: 8,
          fill: "#f0fdf4",
          stroke: "#16a34a",
          "stroke-width": 1.8,
        })
      );
      svg.appendChild(
        el(
          "text",
          { x: 28, y: afterBoxY + 18, class: "macro-svg-sub", fill: "#15803d" },
          "③ マクロ展開後（この定数・式として実行される）"
        )
      );
      svg.appendChild(
        el(
          "text",
          { x: 32, y: afterBoxY + 38, class: "macro-svg-code-bold", fill: "#14532d" },
          macroInfo.expanded_line.trim()
        )
      );

      const svgWrap = document.createElement("div");
      svgWrap.className = "macro-svg-wrap";
      svgWrap.appendChild(svg);
      container.appendChild(svgWrap);

      // 変数との対比解説
      const explain = document.createElement("div");
      explain.className = "macro-explain-box";
      const names = items.map((i) => i.name).join(", ");
      explain.innerHTML = `<strong>ポイント：</strong> <code>${escapeHtmlText(names)}</code> は実行前に置換されるため、シーケンス図では変数の箱（participant）も <code>get</code> 矢印も現れず、展開後の値を使って直接計算・代入されます。`;
      container.appendChild(explain);
    } else {
      const idleNotice = document.createElement("div");
      idleNotice.className = "macro-idle-notice";
      idleNotice.textContent = "現在の行ではマクロは使用されていません。定義済みマクロ一覧を下に表示しています。";
      container.appendChild(idleNotice);
    }

    // 定義済みマクロ一覧テーブル
    if (allMacros && allMacros.length > 0) {
      const listSection = document.createElement("div");
      listSection.className = "macro-list-section";
      const h3 = document.createElement("h3");
      h3.textContent = `ソース内の #define 定義一覧（${allMacros.length}件）`;
      listSection.appendChild(h3);

      const tbl = document.createElement("table");
      tbl.className = "macro-table";
      tbl.innerHTML =
        "<thead><tr><th>行</th><th>マクロ名</th><th>種別</th><th>置換内容</th></tr></thead>";
      const tbody = document.createElement("tbody");
      const activeNames = new Set(
        macroInfo && macroInfo.items ? macroInfo.items.map((x) => x.name) : []
      );
      allMacros.forEach((m) => {
        const tr = document.createElement("tr");
        if (activeNames.has(m.name)) tr.className = "macro-row-active";
        const sig = m.is_func ? `${m.name}(${m.params.join(", ")})` : m.name;
        tr.innerHTML = `<td>${m.def_line}</td><td><code>${escapeHtmlText(sig)}</code></td><td>${m.is_func ? "関数形式" : "定数/オブジェクト"}</td><td><code>${escapeHtmlText(m.replacement)}</code></td>`;
        tbody.appendChild(tr);
      });
      tbl.appendChild(tbody);
      listSection.appendChild(tbl);
      container.appendChild(listSection);
    }

    if (options.showProceedToSeqBtn && typeof options.onProceedToSeq === "function") {
      const footer = document.createElement("div");
      footer.className = "macro-action-footer";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-primary btn-sm";
      btn.textContent = "展開後の実行をシーケンス図で確認 ▶";
      btn.addEventListener("click", options.onProceedToSeq);
      footer.appendChild(btn);
      container.appendChild(footer);
    }

    return container;
  }

  function escapeHtmlText(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  global.SeqRenderer = {
    renderSequenceSvg,
    renderMacroDiagram,
  };
})(window);
