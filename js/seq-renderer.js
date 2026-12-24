/**
 * JavaScript製 PlantUML風 統合SVGシーケンス図レンダラー
 * - PlantUML標準テーマに近いレイアウト・形状・配色（actor人型・participant四角・白活性化バー・responseMessageBelowArrow）
 * - 複数変数を1枚の統合SVGに配置し、if/switch/for/while等の制御枠を横に連結
 * - 制御枠レイヤーを最前面（一番手前）に配置し、透過本体＋不透明タブ/条件ラベルで文字重なりを防止
 * - 全イベント基準の統一タイムスロット座標系により、処理の前後で枠サイズを一切変えない
 * - mainスコープ変数は末尾に×（destroy）をつけず、mainの生存線と同様に下端ボックスまで終端する
 */

(function (global) {
  const SVG_NS = "http://www.w3.org/2000/svg";

  // PlantUML標準テーマに近い配色
  const PUML = {
    BG: "#FFFFFF",
    BORDER: "#181818",
    TEXT: "#000000",
    SUBTEXT: "#333333",
    ENTITY_FILL: "#E2E2F0",
    ACTIVATE_FILL: "#FFFFFF",
    ACTIVATE_WAIT_FILL: "#FEF3C7",
    ACTIVATE_WAIT_STROKE: "#B45309",
    ARROW: "#181818",
    ARROW_HIGHLIGHT: "#B45309",
    LIFELINE: "#181818",
    GROUP_BORDER: "#000000",
    GROUP_TAB_FILL: "#EEEEEE",
    GROUP_DIVIDER: "#000000",
    DESTROY: "#A80036",
    COL_DIVIDER: "#D4D4D8",
    COL_HEADER_BG: "#F4F4F6",
    STEP_BAND: "rgba(254, 249, 195, 0.52)",
    WAIT_BAND: "rgba(254, 243, 199, 0.72)",
  };

  const LAYOUT = {
    TOP_PAD: 14,
    COL_TITLE_H: 26,
    ACTOR_H: 74,
    BODY_TOP_GAP: 16,
    SLOT_H: 30,
    FOOTER_GAP: 18,
    FOOTER_H: 78,
    BOTTOM_PAD: 16,
    MIN_LANE_GAP: 132,
    COL_SIDE_PAD: 44,
    COL_GAP: 22,
    BAR_W: 10,
    PARTICIPANT_H: 30,
    PARTICIPANT_MIN_W: 52,
  };

  const BODY_TOP =
    LAYOUT.TOP_PAD + LAYOUT.COL_TITLE_H + LAYOUT.ACTOR_H + LAYOUT.BODY_TOP_GAP;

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

  function estimateTextWidth(text, fontSize = 13) {
    if (!text) return 0;
    let units = 0;
    for (const ch of String(text)) {
      units += ch.charCodeAt(0) > 0x7f ? 1.02 : 0.58;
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
    if (t === "scanf_waiting") return ["input", ""];
    if (t === "call") return [ev.lbl || "", ""];
    if (t === "func_ret") return [ev.lbl || "", ""];
    return ["", ""];
  }

  /**
   * 選択中の各変数について、全イベント基準で固定のレーン座標・カラム幅を事前計算する。
   * ステップを進めても横幅・枠幅が一切変化しない。
   */
  function computeColumnsLayout(analysisData, activeVars) {
    const events = analysisData.events || [];
    const varMetaMap = analysisData.var_meta || {};
    const columns = [];
    let cursorX = 16;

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

      const gaps = new Array(Math.max(0, lanes.length - 1)).fill(LAYOUT.MIN_LANE_GAP);

      const ensureSpan = (idxA, idxB, textPx) => {
        if (idxA === undefined || idxB === undefined || idxA === idxB) return;
        const lo = Math.min(idxA, idxB);
        const hi = Math.max(idxA, idxB);
        const needed = textPx + 40;
        let current = 0;
        for (let i = lo; i < hi; i++) current += gaps[i];
        if (current < needed) {
          const addPerGap = Math.ceil((needed - current) / (hi - lo));
          for (let i = lo; i < hi; i++) gaps[i] += addPerGap;
        }
      };

      for (const ev of events) {
        const t = ev.type;
        const [reqLbl, resLbl] = getEventArrowLabels(ev);
        const maxPx = Math.max(estimateTextWidth(reqLbl, 12.5), estimateTextWidth(resLbl, 12.5));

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

      for (let i = 0; i < lanes.length - 1; i++) {
        const w1 = estimateTextWidth(lanes[i].displayName, 13) + 26;
        const w2 = estimateTextWidth(lanes[i + 1].displayName, 13) + 26;
        const minHeadGap = Math.ceil((w1 + w2) / 2) + 20;
        if (gaps[i] < minHeadGap) gaps[i] = minHeadGap;
      }

      const relX = [LAYOUT.COL_SIDE_PAD];
      for (let i = 0; i < gaps.length; i++) {
        relX.push(relX[i] + gaps[i]);
      }

      const lastLaneNameW =
        lanes.length > 0
          ? Math.max(LAYOUT.PARTICIPANT_MIN_W, estimateTextWidth(lanes[lanes.length - 1].displayName, 13) + 24)
          : 56;
      const colWidth = Math.max(
        210,
        (relX[relX.length - 1] || LAYOUT.COL_SIDE_PAD) + Math.ceil(lastLaneNameW / 2) + 28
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

    const totalWidth = Math.max(320, cursorX - LAYOUT.COL_GAP + 16);
    return { columns, totalWidth };
  }

  /**
   * PlantUML標準スタイルの人型アクタ（上部ヘッダ・下部フッタ共通）
   * labelPosition: "top"（フッタ用：名前が上・人型が下）または "bottom"（ヘッダ用：人型が上・名前が下）
   */
  function drawPumlActor(parent, x, topY, label, labelPosition = "bottom") {
    const g = el("g", { class: "uml-actor" });
    const textY = labelPosition === "top" ? topY + 13 : topY + 67;
    const figureTop = labelPosition === "top" ? topY + 20 : topY + 4;

    // 頭（PlantUML標準の淡いラベンダーグレー塗り＋黒線）
    g.appendChild(
      el("circle", {
        cx: x,
        cy: figureTop + 9,
        r: 8,
        fill: PUML.ENTITY_FILL,
        stroke: PUML.BORDER,
        "stroke-width": 1.1,
      })
    );
    // 胴体
    g.appendChild(
      el("line", {
        x1: x,
        y1: figureTop + 17,
        x2: x,
        y2: figureTop + 36,
        stroke: PUML.BORDER,
        "stroke-width": 1.1,
      })
    );
    // 腕
    g.appendChild(
      el("line", {
        x1: x - 13,
        y1: figureTop + 24,
        x2: x + 13,
        y2: figureTop + 24,
        stroke: PUML.BORDER,
        "stroke-width": 1.1,
      })
    );
    // 脚
    g.appendChild(
      el("line", {
        x1: x,
        y1: figureTop + 36,
        x2: x - 13,
        y2: figureTop + 49,
        stroke: PUML.BORDER,
        "stroke-width": 1.1,
      })
    );
    g.appendChild(
      el("line", {
        x1: x,
        y1: figureTop + 36,
        x2: x + 13,
        y2: figureTop + 49,
        stroke: PUML.BORDER,
        "stroke-width": 1.1,
      })
    );
    // ラベル
    g.appendChild(
      el(
        "text",
        {
          x,
          y: textY,
          "text-anchor": "middle",
          class: "uml-actor-label",
          fill: PUML.TEXT,
        },
        label
      )
    );
    parent.appendChild(g);
  }

  /**
   * PlantUML標準スタイルの participant（四角ボックス）
   */
  function drawPumlParticipantBox(parent, x, centerY, label) {
    const w = Math.max(LAYOUT.PARTICIPANT_MIN_W, estimateTextWidth(label, 13) + 20);
    const h = LAYOUT.PARTICIPANT_H;
    const g = el("g", { class: "uml-participant" });
    g.appendChild(
      el("rect", {
        x: x - w / 2,
        y: centerY - h / 2,
        width: w,
        height: h,
        rx: 2.5,
        ry: 2.5,
        fill: PUML.ENTITY_FILL,
        stroke: PUML.BORDER,
        "stroke-width": 1.1,
      })
    );
    g.appendChild(
      el(
        "text",
        {
          x,
          y: centerY + 4.5,
          "text-anchor": "middle",
          class: "uml-participant-label",
          fill: PUML.TEXT,
        },
        label
      )
    );
    parent.appendChild(g);
    return { w, h };
  }

  /**
   * PlantUML風矢印（要求 -> は矢印の上、応答 <-- は skinparam responseMessageBelowArrow 準拠で矢印の下にラベル配置）
   */
  function drawPumlArrow(parent, x1, x2, y, label, opts = {}) {
    const {
      dashed = false,
      highlight = false,
      labelBelow = false,
      targetBoxHalfW = 0,
      srcOffset = LAYOUT.BAR_W / 2,
      tgtOffset = LAYOUT.BAR_W / 2,
      stepEventIdx = null,
    } = opts;

    const dir = x2 >= x1 ? 1 : -1;
    const adjX1 = x1 + dir * srcOffset;
    const adjX2 = x2 - dir * (targetBoxHalfW > 0 ? targetBoxHalfW + 1 : tgtOffset);

    const g = el("g", {
      class: `uml-arrow${highlight ? " is-current" : ""}`,
      "data-event-idx": stepEventIdx !== null ? stepEventIdx : undefined,
    });

    const strokeColor = highlight ? PUML.ARROW_HIGHLIGHT : PUML.ARROW;
    const lineAttrs = {
      x1: adjX1,
      y1: y,
      x2: adjX2,
      y2: y,
      stroke: strokeColor,
      "stroke-width": highlight ? 1.8 : 1.15,
      "marker-end": highlight ? "url(#puml-arrow-highlight)" : "url(#puml-arrow-dark)",
    };
    if (dashed) {
      lineAttrs["stroke-dasharray"] = "4,3";
    }
    g.appendChild(el("line", lineAttrs));

    if (label !== undefined && label !== null && String(label) !== "") {
      const midX = (adjX1 + adjX2) / 2;
      const textY = labelBelow ? y + 14 : y - 5;
      const textW = estimateTextWidth(label, 12) + 8;

      g.appendChild(
        el("rect", {
          x: midX - textW / 2,
          y: textY - 11,
          width: textW,
          height: 14,
          rx: 2,
          fill: highlight ? "rgba(254, 249, 195, 0.95)" : "rgba(255, 255, 255, 0.92)",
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
            fill: highlight ? "#92400e" : PUML.TEXT,
          },
          label
        )
      );
    }

    parent.appendChild(g);
  }

  /**
   * PlantUML風の破棄（×）マーク（サブ関数のローカル変数終了時のみ使用）
   */
  function drawPumlDestroyCross(parent, x, y, highlight = false) {
    const r = 8;
    const stroke = highlight ? "#dc2626" : PUML.DESTROY;
    const g = el("g", { class: "uml-destroy" });
    g.appendChild(
      el("line", {
        x1: x - r,
        y1: y - r,
        x2: x + r,
        y2: y + r,
        stroke,
        "stroke-width": 2.2,
      })
    );
    g.appendChild(
      el("line", {
        x1: x + r,
        y1: y - r,
        x2: x - r,
        y2: y + r,
        stroke,
        "stroke-width": 2.2,
      })
    );
    parent.appendChild(g);
  }

  /**
   * 最前面レイヤーに描画する PlantUML風 横断連結 group 枠
   * - 本体の矩形は fill="none"（完全透過）で中の矢印や文字を一切隠さない
   * - 左上五角形タブ（#EEEEEE不透明塗り）と条件ラベル［...］（不透明白背景）は最前面に描き、
   *   ライフラインや活性化バーに絶対に隠れないようにする
   * - 枠サイズは analysisData.blocks の事前確定 start_slot〜end_slot を使うため処理前後で不変
   */
  function drawConnectedPumlBlocks(blocksLayer, analysisData, columns, visibleEndEventIdx) {
    if (columns.length === 0) return BODY_TOP;

    const firstCol = columns[0];
    const lastCol = columns[columns.length - 1];
    const outerLeft = firstCol.x + 8;
    const outerRight = lastCol.x + lastCol.width - 8;

    let maxVisibleBlockBottom = BODY_TOP;
    const blocks = analysisData.blocks || [];

    for (const blk of blocks) {
      if (blk.start_event_idx >= visibleEndEventIdx) continue;

      const inset = Math.min(blk.depth, 5) * 8;
      const bx = outerLeft + inset;
      const bw = Math.max(130, outerRight - outerLeft - inset * 2);
      const byTop = slotToY(blk.start_slot) - 8;
      const byBottom = slotToY(blk.end_slot);
      const bh = Math.max(42, byBottom - byTop);

      if (byBottom > maxVisibleBlockBottom) {
        maxVisibleBlockBottom = byBottom;
      }

      const g = el("g", {
        class: `uml-group-frame uml-group-${blk.kind}`,
        "pointer-events": "none",
      });

      // 外枠（透過塗り＋PlantUML黒線）
      g.appendChild(
        el("rect", {
          x: bx,
          y: byTop,
          width: bw,
          height: bh,
          fill: "none",
          stroke: blk.closed ? PUML.GROUP_BORDER : "none",
          "stroke-width": 1.5,
        })
      );

      // 未閉鎖ブロック（ループ内scanf待ち等）は上・左・右を実線、下端を破線で表現
      if (!blk.closed) {
        g.appendChild(
          el("path", {
            d: `M ${bx} ${byBottom} L ${bx} ${byTop} L ${bx + bw} ${byTop} L ${bx + bw} ${byBottom}`,
            fill: "none",
            stroke: PUML.GROUP_BORDER,
            "stroke-width": 1.5,
          })
        );
        g.appendChild(
          el("line", {
            x1: bx,
            y1: byBottom,
            x2: bx + bw,
            y2: byBottom,
            stroke: PUML.GROUP_BORDER,
            "stroke-width": 1.5,
            "stroke-dasharray": "6,4",
          })
        );
      }

      // PlantUML風：左上の五角形タブ（種別名）＋その右に条件ラベル［...］
      const kindText = String(blk.kind || "group");
      const condText = blk.label ? `[${blk.label}]` : "";
      const tabW = Math.min(bw - 24, Math.max(46, estimateTextWidth(kindText, 12) + 26));
      const tabH = 22;
      const cut = 9;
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
          fill: PUML.GROUP_TAB_FILL,
          stroke: PUML.GROUP_BORDER,
          "stroke-width": 1.4,
        })
      );
      g.appendChild(
        el(
          "text",
          {
            x: bx + 10,
            y: byTop + 15,
            class: "uml-group-tab-text",
            fill: PUML.TEXT,
          },
          kindText
        )
      );

      if (condText) {
        const condX = bx + tabW + 8;
        const condW = Math.min(bw - tabW - 14, estimateTextWidth(condText, 11.5) + 12);
        g.appendChild(
          el("rect", {
            x: condX - 3,
            y: byTop + 3,
            width: Math.max(24, condW),
            height: 17,
            rx: 2,
            fill: "#FFFFFF",
          })
        );
        g.appendChild(
          el(
            "text",
            {
              x: condX + 2,
              y: byTop + 15,
              class: "uml-group-cond-text",
              fill: PUML.TEXT,
            },
            condText
          )
        );
      }

      // else / else-if 横断破線仕切り（不透明白背景の［...］ラベルを最前面に）
      for (const div of blk.dividers || []) {
        if (div.event_idx >= visibleEndEventIdx) continue;
        const dy = slotToY(div.slot) - 6;
        g.appendChild(
          el("line", {
            x1: bx,
            y1: dy,
            x2: bx + bw,
            y2: dy,
            stroke: PUML.GROUP_DIVIDER,
            "stroke-width": 1.2,
            "stroke-dasharray": "4,3",
          })
        );
        const dLbl = `[${div.label}]`;
        const dW = estimateTextWidth(dLbl, 11.5) + 12;
        g.appendChild(
          el("rect", {
            x: bx + 8,
            y: dy + 3,
            width: dW,
            height: 17,
            rx: 2,
            fill: "#FFFFFF",
          })
        );
        g.appendChild(
          el(
            "text",
            {
              x: bx + 13,
              y: dy + 15,
              class: "uml-group-divider-text",
              fill: PUML.TEXT,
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
    const bodyBottomMax = BODY_TOP + totalSlots * LAYOUT.SLOT_H;
    const totalHeight = Math.ceil(
      bodyBottomMax + LAYOUT.FOOTER_GAP + LAYOUT.FOOTER_H + LAYOUT.BOTTOM_PAD
    );

    const svg = el("svg", {
      xmlns: SVG_NS,
      width: totalWidth,
      height: totalHeight,
      viewBox: `0 0 ${totalWidth} ${totalHeight}`,
      class: "unified-seq-svg",
    });

    // PlantUML風 鋭角矢じりマーカー
    const defs = el("defs");
    const addMarker = (id, color) => {
      const m = el("marker", {
        id,
        viewBox: "0 0 10 10",
        refX: 9,
        refY: 5,
        markerWidth: 8,
        markerHeight: 8,
        orient: "auto-start-reverse",
      });
      m.appendChild(el("path", { d: "M 0 1 L 10 5 L 0 9 L 2.5 5 z", fill: color }));
      defs.appendChild(m);
    };
    addMarker("puml-arrow-dark", PUML.ARROW);
    addMarker("puml-arrow-highlight", PUML.ARROW_HIGHLIGHT);
    svg.appendChild(defs);

    // 白背景
    svg.appendChild(
      el("rect", {
        x: 0,
        y: 0,
        width: totalWidth,
        height: totalHeight,
        fill: PUML.BG,
      })
    );

    // レイヤー順（最重要：blocksLayer を一番前面＝最後に追加！）
    // 1.カラム区切り・タイトル -> 2.現在ステップ帯 -> 3.ライフライン/活性化バー -> 4.ヘッダ/フッタ/participant -> 5.矢印/× -> 6.横断連結枠（最前面！）
    const colBgLayer = el("g", { class: "layer-columns-bg" });
    const stepHighlightLayer = el("g", { class: "layer-step-highlight" });
    const lifelinesLayer = el("g", { class: "layer-lifelines" });
    const headersLayer = el("g", { class: "layer-headers" });
    const arrowsLayer = el("g", { class: "layer-arrows" });
    const blocksLayer = el("g", { class: "layer-blocks-front" });

    svg.appendChild(colBgLayer);
    svg.appendChild(stepHighlightLayer);
    svg.appendChild(lifelinesLayer);
    svg.appendChild(headersLayer);
    svg.appendChild(arrowsLayer);
    svg.appendChild(blocksLayer);

    // 1. 変数ごとの見出しバーと控えめな区切り線（PlantUMLのクリーンな白地を維持）
    columns.forEach((col, colIdx) => {
      colBgLayer.appendChild(
        el("rect", {
          x: col.x,
          y: LAYOUT.TOP_PAD,
          width: col.width,
          height: LAYOUT.COL_TITLE_H,
          rx: 4,
          fill: PUML.COL_HEADER_BG,
          stroke: PUML.COL_DIVIDER,
          "stroke-width": 1,
        })
      );
      headersLayer.appendChild(
        el(
          "text",
          {
            x: col.x + col.width / 2,
            y: LAYOUT.TOP_PAD + 17,
            "text-anchor": "middle",
            class: "uml-col-title",
            fill: PUML.TEXT,
          },
          `変数: ${col.varName}`
        )
      );
      // 隣接変数間の薄い縦区切りガイド（連結枠の妨げにならない控えめな破線）
      if (colIdx > 0) {
        const sepX = col.x - LAYOUT.COL_GAP / 2;
        colBgLayer.appendChild(
          el("line", {
            x1: sepX,
            y1: LAYOUT.TOP_PAD + LAYOUT.COL_TITLE_H + 8,
            x2: sepX,
            y2: totalHeight - LAYOUT.BOTTOM_PAD,
            stroke: "#E4E4E7",
            "stroke-width": 1,
            "stroke-dasharray": "3,4",
          })
        );
      }
    });

    // 2. 現在ステップで実行されたイベント範囲の淡いハイライト帯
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
        const hy1 = slotToY(minSlot) - 16;
        const hy2 = slotToY(maxSlot) + 18;
        const leftX = columns[0].x + 2;
        const rightX = columns[columns.length - 1].x + columns[columns.length - 1].width - 2;
        stepHighlightLayer.appendChild(
          el("rect", {
            x: leftX,
            y: hy1,
            width: rightX - leftX,
            height: Math.max(26, hy2 - hy1),
            rx: 3,
            fill: stepObj.is_waiting_input ? PUML.WAIT_BAND : PUML.STEP_BAND,
          })
        );
      }
    }

    // 6. 横断連結された制御枠を最前面レイヤーに描画（先に下端Yを取得してライフライン長と揃える）
    const maxVisibleBlockBottom = drawConnectedPumlBlocks(
      blocksLayer,
      analysisData,
      columns,
      visibleEndIdx
    );

    // 現在の進行下端Y座標を算出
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
      ? Math.max(slotToY(mainEndSlot), maxVisibleBlockBottom + 12)
      : Math.max(BODY_TOP + 24, slotToY(maxVisibleEventSlot) + 20);

    const lifelineBottomY = Math.max(activeBottomY, maxVisibleBlockBottom + 14);
    const footerTopY = lifelineBottomY + 6;

    // 3, 4, 5. 各変数カラムのアクタ・変数・ライフライン・活性化バー・矢印・フッタを描画
    const actorHeaderTop = LAYOUT.TOP_PAD + LAYOUT.COL_TITLE_H + 4;
    const lifelineTopY = actorHeaderTop + LAYOUT.ACTOR_H;

    for (const col of columns) {
      const varName = col.varName;
      const actorIntervals = new Map();
      const activeActorStart = new Map();
      const varState = new Map();

      for (const lane of col.lanes) {
        if (lane.kind === "actor") {
          drawPumlActor(headersLayer, lane.x, actorHeaderTop, lane.displayName, "bottom");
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
            boxHalfW: 26,
          });
        }
      }

      for (let i = 0; i < visibleEndIdx; i++) {
        const ev = events[i];
        if (!ev) continue;
        const isCurrent = Boolean(stepObj) && i >= currentStartIdx && i < visibleEndIdx;
        const t = ev.type;
        const y1 = slotToY(ev.slot_start);
        const y2 = slotToY(ev.slot_end);

        if (t === "call") {
          if (col.relatedSet.has(ev.src) && col.relatedSet.has(ev.tgt)) {
            const srcLane = col.lanes[col.laneIndexMap.get(`actor:${ev.src}`)];
            const tgtLane = col.lanes[col.laneIndexMap.get(`actor:${ev.tgt}`)];
            if (srcLane && tgtLane) {
              activeActorStart.set(tgtLane.key, y1);
              drawPumlArrow(arrowsLayer, srcLane.x, tgtLane.x, y1, ev.lbl || "", {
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
              drawPumlArrow(arrowsLayer, srcLane.x, tgtLane.x, y1, ev.lbl || "", {
                dashed: true,
                labelBelow: true,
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
              drawPumlArrow(arrowsLayer, srcLane.x, userLane.x, y1, "input", {
                highlight: true,
                stepEventIdx: i,
              });
              const waitBadgeX = userLane.x;
              const waitBadgeY = y1 + 22;
              arrowsLayer.appendChild(
                el("rect", {
                  x: waitBadgeX - 38,
                  y: waitBadgeY - 10,
                  width: 76,
                  height: 18,
                  rx: 9,
                  fill: "#FEF3C7",
                  stroke: "#D97706",
                  "stroke-width": 1.2,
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
                    fill: "#92400E",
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
              drawPumlArrow(arrowsLayer, srcLane.x, userLane.x, y1, "input", {
                highlight: isCurrent,
                stepEventIdx: i,
              });
              drawPumlArrow(arrowsLayer, userLane.x, srcLane.x, y2, String(ev.val), {
                dashed: true,
                labelBelow: true,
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
              const boxDims = drawPumlParticipantBox(headersLayer, vLane.x, y1, vLane.displayName);
              st.boundY = y1;
              st.boxHalfW = boxDims.w / 2;
              drawPumlArrow(arrowsLayer, srcLane.x, vLane.x, y1, `<<bind>> ${varName}`, {
                highlight: isCurrent,
                targetBoxHalfW: st.boxHalfW,
                stepEventIdx: i,
              });
              drawPumlArrow(arrowsLayer, vLane.x, srcLane.x, y2, `@${varName}`, {
                dashed: true,
                labelBelow: true,
                highlight: isCurrent,
                srcOffset: 1,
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
                const boxDims = drawPumlParticipantBox(headersLayer, vLane.x, y1 - 14, vLane.displayName);
                st.boundY = y1 - 14;
                st.boxHalfW = boxDims.w / 2;
              }
              if (st.activeStartY === null) {
                st.activeStartY = y1;
              }
              drawPumlArrow(arrowsLayer, srcLane.x, vLane.x, y1, `<<${t}>> ${varName}=${ev.val}`, {
                highlight: isCurrent,
                stepEventIdx: i,
              });
              drawPumlArrow(arrowsLayer, vLane.x, srcLane.x, y2, String(ev.val), {
                dashed: true,
                labelBelow: true,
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
              drawPumlArrow(arrowsLayer, srcLane.x, vLane.x, y1, "get", {
                highlight: isCurrent,
                stepEventIdx: i,
              });
              drawPumlArrow(arrowsLayer, vLane.x, srcLane.x, y2, String(ev.val), {
                dashed: true,
                labelBelow: true,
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
              drawPumlDestroyCross(arrowsLayer, vLane.x, y1, isCurrent);
            }
          }
        }
      }

      // ライフライン・白活性化バー・下部PlantUMLフッタを描画
      for (const lane of col.lanes) {
        if (lane.kind === "actor") {
          lifelinesLayer.appendChild(
            el("line", {
              x1: lane.x,
              y1: lifelineTopY,
              x2: lane.x,
              y2: lifelineBottomY,
              stroke: PUML.LIFELINE,
              "stroke-width": 1.0,
              "stroke-dasharray": "5,5",
            })
          );

          const intervals = [...(actorIntervals.get(lane.key) || [])];
          if (activeActorStart.has(lane.key)) {
            intervals.push({
              startY: activeActorStart.get(lane.key),
              endY: activeBottomY,
              isWaiting: lane.isUser && Boolean(stepObj && stepObj.is_waiting_input),
            });
          }

          for (const iv of intervals) {
            const barH = Math.max(10, iv.endY - iv.startY);
            lifelinesLayer.appendChild(
              el("rect", {
                x: lane.x - LAYOUT.BAR_W / 2,
                y: iv.startY,
                width: LAYOUT.BAR_W,
                height: barH,
                fill: iv.isWaiting ? PUML.ACTIVATE_WAIT_FILL : PUML.ACTIVATE_FILL,
                stroke: iv.isWaiting ? PUML.ACTIVATE_WAIT_STROKE : PUML.BORDER,
                "stroke-width": 1.1,
              })
            );
          }

          // PlantUML標準の下部アクタフッタ
          drawPumlActor(headersLayer, lane.x, footerTopY, lane.displayName, "top");
        } else {
          const st = varState.get(lane.key);
          if (st.boundY === null) continue;

          const startLineY = st.boundY + LAYOUT.PARTICIPANT_H / 2;
          // main変数は×をつけず、mainの生存線と全く同じ下端まで伸ばす
          const endLineY = st.destroyedY !== null ? st.destroyedY : lifelineBottomY;

          if (endLineY > startLineY) {
            lifelinesLayer.appendChild(
              el("line", {
                x1: lane.x,
                y1: startLineY,
                x2: lane.x,
                y2: endLineY,
                stroke: PUML.LIFELINE,
                "stroke-width": 1.0,
                "stroke-dasharray": "5,5",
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
            const barH = Math.max(10, iv.endY - iv.startY);
            lifelinesLayer.appendChild(
              el("rect", {
                x: lane.x - LAYOUT.BAR_W / 2,
                y: iv.startY,
                width: LAYOUT.BAR_W,
                height: barH,
                fill: PUML.ACTIVATE_FILL,
                stroke: PUML.BORDER,
                "stroke-width": 1.1,
              })
            );
          }

          // destroy（×）されずに生存している変数（main変数等）は、mainと同様に下端ボックスを描画
          if (st.destroyedY === null) {
            drawPumlParticipantBox(headersLayer, lane.x, footerTopY + LAYOUT.PARTICIPANT_H / 2, lane.displayName);
          }
        }
      }
    }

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

  global.SeqRenderer = {
    renderSequenceSvg,
  };
})(window);
