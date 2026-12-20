import {
  NHSO_SECTIONS,
  HAIT_ITEMS,
  MINOR_OR_SECTIONS,
  NURSE_NOTE_SECTIONS,
  RISK_GROUPS,
  getAllItemsMap,
} from './criteria.js';

export const PASS_THRESHOLD = 80;

// Thai Buddhist Era date utilities (DD/MM/YYYY พ.ศ.)
export function formatThaiDate(isoDate) {
  if (!isoDate) return '-';
  const parts = String(isoDate).split('-');
  if (parts.length !== 3) return isoDate;
  const [y, m, d] = parts;
  const beYear = Number(y) + 543;
  if (Number.isNaN(beYear)) return isoDate;
  return `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${beYear}`;
}

export function getTodayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseIsoParts(isoDate) {
  const safe = isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? isoDate : getTodayIso();
  const [y, m, d] = safe.split('-').map(Number);
  return { yearCE: y, yearBE: y + 543, month: m, day: d };
}

export function buildIsoDate(yearBE, month, day) {
  const yearCE = Number(yearBE) - 543;
  const m = Math.max(1, Math.min(12, Number(month)));
  const maxDay = new Date(yearCE, m, 0).getDate();
  const d = Math.max(1, Math.min(maxDay, Number(day)));
  return `${yearCE}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function scoreBinarySections(sections, answers) {
  let pass = 0;
  let fail = 0;
  let na = 0;
  let totalItems = 0;
  let answered = 0;

  for (const sec of sections) {
    for (const item of sec.items) {
      totalItems += 1;
      const val = answers[item.id];
      if (!val) continue;
      answered += 1;
      const opt = item.options.find((o) => o.value === val);
      if (!opt) continue;
      if (opt.kind === 'pass') pass += 1;
      else if (opt.kind === 'fail') fail += 1;
      else if (opt.kind === 'na') na += 1;
    }
  }

  const applicable = pass + fail;
  const pct = applicable > 0 ? Math.round((pass / applicable) * 1000) / 10 : null;
  return { pass, fail, na, applicable, answered, totalItems, unanswered: totalItems - answered, pct };
}

export function scoreHait(answers) {
  let score = 0;
  let maxApplicable = 0;
  let answered = 0;
  let na = 0;
  const totalItems = HAIT_ITEMS.length;

  for (const item of HAIT_ITEMS) {
    const val = answers[item.id];
    if (val === undefined || val === null || val === '') continue;
    answered += 1;
    const opt = item.options.find((o) => o.value === String(val));
    if (!opt) continue;
    if (opt.kind === 'na') na += 1;
    else {
      score += opt.score;
      maxApplicable += item.maxScore;
    }
  }

  const pct = maxApplicable > 0 ? Math.round((score / maxApplicable) * 1000) / 10 : null;
  return { score, maxApplicable, na, answered, totalItems, unanswered: totalItems - answered, pct };
}

export function scoreNurseNote(answers) {
  const core = scoreBinarySections(NURSE_NOTE_SECTIONS, answers);
  const riskPseudoSections = RISK_GROUPS.map((g) => ({
    id: g.id,
    items: [g.screenItem, ...g.followUpItems],
  }));
  const risk = scoreBinarySections(riskPseudoSections, answers);

  const pass = core.pass + risk.pass;
  const fail = core.fail + risk.fail;
  const na = core.na + risk.na;
  const applicable = pass + fail;
  const answered = core.answered + risk.answered;
  const totalItems = core.totalItems + risk.totalItems;
  const pct = applicable > 0 ? Math.round((pass / applicable) * 1000) / 10 : null;

  return { pass, fail, na, applicable, answered, totalItems, unanswered: totalItems - answered, pct, core, risk };
}

export function computeAuditSummary(audit) {
  const selected = Array.isArray(audit.selectedModules) ? audit.selectedModules : [];
  const answers = audit.answers || {};

  const modules = {};
  if (selected.includes('NHSO')) modules.NHSO = scoreBinarySections(NHSO_SECTIONS, answers);
  if (selected.includes('HAIT')) modules.HAIT = scoreHait(answers);
  if (selected.includes('MINOR_OR')) modules.MINOR_OR = scoreBinarySections(MINOR_OR_SECTIONS, answers);
  modules.NURSE_NOTE = scoreNurseNote(answers);

  const activePcts = Object.values(modules)
    .map((m) => m.pct)
    .filter((p) => p !== null);

  const overallPct =
    activePcts.length > 0
      ? Math.round((activePcts.reduce((a, b) => a + b, 0) / activePcts.length) * 10) / 10
      : null;

  const totalUnanswered = Object.values(modules).reduce((acc, m) => acc + m.unanswered, 0);
  const totalItems = Object.values(modules).reduce((acc, m) => acc + m.totalItems, 0);

  return {
    modules,
    overallPct,
    passed: overallPct !== null && overallPct >= PASS_THRESHOLD,
    totalItems,
    totalAnswered: totalItems - totalUnanswered,
    totalUnanswered,
  };
}

export function computeDashboardStats(audits) {
  const count = audits.length;
  if (count === 0) {
    return {
      count: 0,
      avgOverall: 0,
      avgNurseNote: 0,
      avgNhso: null,
      avgHait: null,
      avgMinorOr: null,
      passedCount: 0,
      failedCount: 0,
      passRate: 0,
      byUnit: [],
      byDate: [],
      topDeficiencies: [],
    };
  }

  let overallSum = 0;
  let overallN = 0;
  let nnSum = 0;
  let nnN = 0;
  let nhsoSum = 0;
  let nhsoN = 0;
  let haitSum = 0;
  let haitN = 0;
  let orSum = 0;
  let orN = 0;
  let passedCount = 0;

  const unitMap = new Map();
  const dateMap = new Map();
  const defMap = new Map();
  const itemsMap = getAllItemsMap();

  for (const audit of audits) {
    const summary = computeAuditSummary(audit);
    if (summary.overallPct !== null) {
      overallSum += summary.overallPct;
      overallN += 1;
      if (summary.passed) passedCount += 1;
    }
    if (summary.modules.NURSE_NOTE?.pct !== null) {
      nnSum += summary.modules.NURSE_NOTE.pct;
      nnN += 1;
    }
    if (summary.modules.NHSO?.pct !== null && summary.modules.NHSO?.pct !== undefined) {
      nhsoSum += summary.modules.NHSO.pct;
      nhsoN += 1;
    }
    if (summary.modules.HAIT?.pct !== null && summary.modules.HAIT?.pct !== undefined) {
      haitSum += summary.modules.HAIT.pct;
      haitN += 1;
    }
    if (summary.modules.MINOR_OR?.pct !== null && summary.modules.MINOR_OR?.pct !== undefined) {
      orSum += summary.modules.MINOR_OR.pct;
      orN += 1;
    }

    // By Unit -> Room
    const unitName = audit.unit || 'ไม่ระบุหน่วย';
    const roomName = audit.room || 'ไม่ระบุห้องตรวจ';
    if (!unitMap.has(unitName)) {
      unitMap.set(unitName, { unit: unitName, count: 0, overallSum: 0, nnSum: 0, roomsMap: new Map() });
    }
    const u = unitMap.get(unitName);
    u.count += 1;
    u.overallSum += summary.overallPct ?? 0;
    u.nnSum += summary.modules.NURSE_NOTE?.pct ?? 0;

    if (!u.roomsMap.has(roomName)) {
      u.roomsMap.set(roomName, {
        unit: unitName,
        room: roomName,
        count: 0,
        overallSum: 0,
        nnSum: 0,
        itemStats: new Map(), // itemId -> { id, label, moduleCode, sectionTitle, evaluated, failed }
      });
    }
    const r = u.roomsMap.get(roomName);
    r.count += 1;
    r.overallSum += summary.overallPct ?? 0;
    r.nnSum += summary.modules.NURSE_NOTE?.pct ?? 0;

    // By Date (for Trend chart)
    const dKey = audit.auditDate || 'unknown';
    if (!dateMap.has(dKey)) {
      dateMap.set(dKey, { date: dKey, count: 0, overallSum: 0, nnSum: 0 });
    }
    const d = dateMap.get(dKey);
    d.count += 1;
    d.overallSum += summary.overallPct ?? 0;
    d.nnSum += summary.modules.NURSE_NOTE?.pct ?? 0;

    // Deficiencies (global + per-room item stats)
    const answers = audit.answers || {};
    for (const [itemId, val] of Object.entries(answers)) {
      const meta = itemsMap.get(itemId);
      if (!meta) continue;
      if (meta.moduleCode !== 'NURSE_NOTE' && !(audit.selectedModules || []).includes(meta.moduleCode)) continue;
      const opt = meta.options.find((o) => o.value === String(val));
      if (!opt || opt.kind === 'na') continue;

      // Track room-level evaluated & failed counts (excluding N/A)
      if (!r.itemStats.has(itemId)) {
        r.itemStats.set(itemId, {
          id: itemId,
          label: meta.label,
          moduleCode: meta.moduleCode,
          sectionTitle: meta.sectionTitle,
          evaluated: 0,
          failed: 0,
        });
      }
      const stat = r.itemStats.get(itemId);
      stat.evaluated += 1;

      const isDeficient = opt.kind === 'fail' || (meta.moduleCode === 'HAIT' && opt.kind === 'partial');
      if (isDeficient) {
        stat.failed += 1;
        if (!defMap.has(itemId)) {
          defMap.set(itemId, {
            id: itemId,
            label: meta.label,
            moduleCode: meta.moduleCode,
            sectionTitle: meta.sectionTitle,
            count: 0,
          });
        }
        defMap.get(itemId).count += 1;
      }
    }
  }

  const byUnit = Array.from(unitMap.values())
    .map((u) => ({
      unit: u.unit,
      count: u.count,
      avgOverall: Math.round((u.overallSum / u.count) * 10) / 10,
      avgNurseNote: Math.round((u.nnSum / u.count) * 10) / 10,
      rooms: Array.from(u.roomsMap.values())
        .map((r) => {
          // Group deficient items by moduleCode + sectionTitle
          const secMap = new Map();
          let totalDeficientItems = 0;
          for (const st of r.itemStats.values()) {
            const secKey = `${st.moduleCode}::${st.sectionTitle}`;
            if (!secMap.has(secKey)) {
              secMap.set(secKey, {
                moduleCode: st.moduleCode,
                sectionTitle: st.sectionTitle,
                evaluatedTotal: 0,
                failedTotal: 0,
                items: [],
              });
            }
            const secObj = secMap.get(secKey);
            secObj.evaluatedTotal += st.evaluated;
            secObj.failedTotal += st.failed;
            if (st.failed > 0) {
              totalDeficientItems += 1;
              secObj.items.push({
                id: st.id,
                label: st.label,
                failed: st.failed,
                evaluated: st.evaluated,
                deficiencyPct: Math.round((st.failed / st.evaluated) * 1000) / 10,
              });
            }
          }
          const deficientSections = Array.from(secMap.values())
            .filter((s) => s.items.length > 0)
            .map((s) => ({
              ...s,
              sectionDeficiencyPct:
                s.evaluatedTotal > 0 ? Math.round((s.failedTotal / s.evaluatedTotal) * 1000) / 10 : 0,
              items: s.items.sort((a, b) => b.deficiencyPct - a.deficiencyPct || b.failed - a.failed),
            }))
            .sort((a, b) => b.sectionDeficiencyPct - a.sectionDeficiencyPct);

          return {
            unit: r.unit,
            room: r.room,
            count: r.count,
            avgOverall: Math.round((r.overallSum / r.count) * 10) / 10,
            avgNurseNote: Math.round((r.nnSum / r.count) * 10) / 10,
            totalDeficientItems,
            deficientSections,
          };
        })
        .sort((a, b) => a.avgOverall - b.avgOverall),
    }))
    .sort((a, b) => a.avgOverall - b.avgOverall);

  const byDate = Array.from(dateMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      date: d.date,
      thaiDate: formatThaiDate(d.date),
      count: d.count,
      avgOverall: Math.round((d.overallSum / d.count) * 10) / 10,
      avgNurseNote: Math.round((d.nnSum / d.count) * 10) / 10,
    }));

  const topDeficiencies = Array.from(defMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  return {
    count,
    avgOverall: overallN > 0 ? Math.round((overallSum / overallN) * 10) / 10 : 0,
    avgNurseNote: nnN > 0 ? Math.round((nnSum / nnN) * 10) / 10 : 0,
    avgNhso: nhsoN > 0 ? Math.round((nhsoSum / nhsoN) * 10) / 10 : null,
    avgHait: haitN > 0 ? Math.round((haitSum / haitN) * 10) / 10 : null,
    avgMinorOr: orN > 0 ? Math.round((orSum / orN) * 10) / 10 : null,
    passedCount,
    failedCount: overallN - passedCount,
    passRate: overallN > 0 ? Math.round((passedCount / overallN) * 1000) / 10 : 0,
    byUnit,
    byDate,
    topDeficiencies,
  };
}

// Single-audit deficiency breakdown grouped by Section with % deficient per section
export function computeSingleAuditDeficienciesBySection(audit) {
  const itemsMap = getAllItemsMap();
  const secMap = new Map();
  const answers = audit.answers || {};
  const selected = audit.selectedModules || [];

  for (const [itemId, val] of Object.entries(answers)) {
    const meta = itemsMap.get(itemId);
    if (!meta) continue;
    if (meta.moduleCode !== 'NURSE_NOTE' && !selected.includes(meta.moduleCode)) continue;
    const opt = meta.options.find((o) => o.value === String(val));
    if (!opt || opt.kind === 'na') continue;

    const secKey = `${meta.moduleCode}::${meta.sectionTitle}`;
    if (!secMap.has(secKey)) {
      secMap.set(secKey, {
        moduleCode: meta.moduleCode,
        sectionTitle: meta.sectionTitle,
        evaluated: 0,
        failed: 0,
        items: [],
      });
    }
    const sec = secMap.get(secKey);
    sec.evaluated += 1;
    if (opt.kind === 'fail' || (meta.moduleCode === 'HAIT' && opt.kind === 'partial')) {
      sec.failed += 1;
      sec.items.push({ label: meta.label, val: opt.label });
    }
  }

  return Array.from(secMap.values())
    .filter((s) => s.failed > 0)
    .map((s) => ({
      ...s,
      deficiencyPct: s.evaluated > 0 ? Math.round((s.failed / s.evaluated) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.deficiencyPct - a.deficiencyPct);
}

// Ordered list of module -> sections -> items for per-item reporting
export function getStructuredCriteria() {
  return [
    {
      moduleCode: 'NHSO',
      isRubric: false,
      sections: NHSO_SECTIONS.map((s) => ({
        id: s.id,
        title: s.title,
        items: s.items.map((it) => ({ ...it, maxScore: 1 })),
      })),
    },
    {
      moduleCode: 'HAIT',
      isRubric: true,
      sections: [
        {
          id: 'hait',
          title: 'เกณฑ์คะแนน HA IT (6 ข้อหลัก เต็ม 16 คะแนน)',
          items: HAIT_ITEMS.map((it) => ({ ...it })),
        },
      ],
    },
    {
      moduleCode: 'MINOR_OR',
      isRubric: false,
      sections: MINOR_OR_SECTIONS.map((s) => ({
        id: s.id,
        title: s.title,
        items: s.items.map((it) => ({ ...it, maxScore: 1 })),
      })),
    },
    {
      moduleCode: 'NURSE_NOTE',
      isRubric: false,
      sections: [
        ...NURSE_NOTE_SECTIONS.map((s) => ({
          id: s.id,
          title: s.title,
          items: s.items.map((it) => ({ ...it, maxScore: 1 })),
        })),
        ...RISK_GROUPS.map((g) => ({
          id: g.id,
          title: `กลุ่มความเสี่ยง: ${g.title}`,
          items: [g.screenItem, ...g.followUpItems].map((it) => ({ ...it, maxScore: 1 })),
        })),
      ],
    },
  ];
}

// Resolve a single item's score details from an audit's answers
export function evaluateSingleItemAnswer(item, rawVal, isRubric = false) {
  const maxScore = item.maxScore ?? 1;
  if (rawVal === undefined || rawVal === null || rawVal === '') {
    return {
      rawVal: '',
      answerLabel: 'ยังไม่ประเมิน',
      kind: 'empty',
      score: null,
      maxScore,
      pct: null,
    };
  }
  const opt = item.options.find((o) => o.value === String(rawVal));
  if (!opt) {
    return {
      rawVal: String(rawVal),
      answerLabel: String(rawVal),
      kind: 'empty',
      score: null,
      maxScore,
      pct: null,
    };
  }
  if (opt.kind === 'na') {
    return {
      rawVal: opt.value,
      answerLabel: opt.label,
      kind: 'na',
      score: null,
      maxScore,
      pct: null,
    };
  }
  if (isRubric) {
    const sc = typeof opt.score === 'number' ? opt.score : 0;
    return {
      rawVal: opt.value,
      answerLabel: opt.label,
      kind: opt.kind,
      score: sc,
      maxScore,
      pct: maxScore > 0 ? Math.round((sc / maxScore) * 1000) / 10 : null,
    };
  }
  const sc = opt.kind === 'pass' ? 1 : 0;
  return {
    rawVal: opt.value,
    answerLabel: opt.label,
    kind: opt.kind,
    score: sc,
    maxScore: 1,
    pct: sc * 100,
  };
}

// Per-item score breakdown for a SINGLE audit record (only active modules + Nurse Note)
export function computeSingleAuditItemScores(audit) {
  const selected = Array.isArray(audit.selectedModules) ? audit.selectedModules : [];
  const answers = audit.answers || {};
  const structured = getStructuredCriteria();
  const modules = [];

  for (const mod of structured) {
    if (mod.moduleCode !== 'NURSE_NOTE' && !selected.includes(mod.moduleCode)) continue;
    let modScore = 0;
    let modMax = 0;
    let modEvaluated = 0;
    let modNa = 0;
    let modEmpty = 0;

    const sections = mod.sections.map((sec) => {
      let secScore = 0;
      let secMax = 0;
      let secEvaluated = 0;
      let secNa = 0;

      const items = sec.items.map((item) => {
        const res = evaluateSingleItemAnswer(item, answers[item.id], mod.isRubric);
        if (res.kind === 'na') {
          secNa += 1;
          modNa += 1;
        } else if (res.kind === 'empty') {
          modEmpty += 1;
        } else {
          secEvaluated += 1;
          modEvaluated += 1;
          secScore += res.score;
          secMax += res.maxScore;
          modScore += res.score;
          modMax += res.maxScore;
        }
        return {
          id: item.id,
          label: item.label,
          ...res,
        };
      });

      return {
        id: sec.id,
        title: sec.title,
        score: secScore,
        maxScore: secMax,
        evaluated: secEvaluated,
        na: secNa,
        pct: secMax > 0 ? Math.round((secScore / secMax) * 1000) / 10 : null,
        items,
      };
    });

    modules.push({
      moduleCode: mod.moduleCode,
      isRubric: mod.isRubric,
      score: modScore,
      maxScore: modMax,
      evaluated: modEvaluated,
      na: modNa,
      unanswered: modEmpty,
      pct: modMax > 0 ? Math.round((modScore / modMax) * 1000) / 10 : null,
      sections,
    });
  }

  return modules;
}

// Aggregated per-item score breakdown across multiple audits (for Dashboard, Excel, PDF)
export function computePerItemStats(audits) {
  const structured = getStructuredCriteria();
  const modules = [];

  for (const mod of structured) {
    const eligibleAudits =
      mod.moduleCode === 'NURSE_NOTE'
        ? audits
        : audits.filter((a) => Array.isArray(a.selectedModules) && a.selectedModules.includes(mod.moduleCode));

    let modScoreSum = 0;
    let modMaxScoreSum = 0;
    let modEvaluatedTotal = 0;

    const sections = mod.sections.map((sec) => {
      let secScoreSum = 0;
      let secMaxScoreSum = 0;
      let secEvaluatedTotal = 0;

      const items = sec.items.map((item) => {
        const maxScore = item.maxScore ?? 1;
        let evaluated = 0;
        let pass = 0;
        let partial = 0;
        let fail = 0;
        let na = 0;
        let unanswered = 0;
        let scoreSum = 0;
        let maxScoreSum = 0;

        for (const audit of eligibleAudits) {
          const ans = (audit.answers || {})[item.id];
          const res = evaluateSingleItemAnswer(item, ans, mod.isRubric);
          if (res.kind === 'na') {
            na += 1;
          } else if (res.kind === 'empty') {
            unanswered += 1;
          } else {
            evaluated += 1;
            scoreSum += res.score;
            maxScoreSum += res.maxScore;
            if (res.kind === 'pass') pass += 1;
            else if (res.kind === 'partial') partial += 1;
            else if (res.kind === 'fail') fail += 1;
          }
        }

        secScoreSum += scoreSum;
        secMaxScoreSum += maxScoreSum;
        secEvaluatedTotal += evaluated;

        return {
          id: item.id,
          label: item.label,
          moduleCode: mod.moduleCode,
          sectionId: sec.id,
          sectionTitle: sec.title,
          isRubric: mod.isRubric,
          maxScore,
          eligibleCount: eligibleAudits.length,
          evaluated,
          pass,
          partial,
          fail,
          na,
          unanswered,
          scoreSum,
          maxScoreSum,
          avgScore: evaluated > 0 ? Math.round((scoreSum / evaluated) * 100) / 100 : null,
          pct: maxScoreSum > 0 ? Math.round((scoreSum / maxScoreSum) * 1000) / 10 : null,
          deficiencyPct: evaluated > 0 ? Math.round(((fail + partial) / evaluated) * 1000) / 10 : null,
        };
      });

      modScoreSum += secScoreSum;
      modMaxScoreSum += secMaxScoreSum;
      modEvaluatedTotal += secEvaluatedTotal;

      return {
        id: sec.id,
        title: sec.title,
        scoreSum: secScoreSum,
        maxScoreSum: secMaxScoreSum,
        evaluatedTotal: secEvaluatedTotal,
        pct: secMaxScoreSum > 0 ? Math.round((secScoreSum / secMaxScoreSum) * 1000) / 10 : null,
        items,
      };
    });

    modules.push({
      moduleCode: mod.moduleCode,
      isRubric: mod.isRubric,
      auditCount: eligibleAudits.length,
      scoreSum: modScoreSum,
      maxScoreSum: modMaxScoreSum,
      evaluatedTotal: modEvaluatedTotal,
      pct: modMaxScoreSum > 0 ? Math.round((modScoreSum / modMaxScoreSum) * 1000) / 10 : null,
      sections,
    });
  }

  return modules;
}
