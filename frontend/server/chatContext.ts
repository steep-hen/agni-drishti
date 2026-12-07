import { getHistoricalContextData } from './historical.js';
import { getReviewStats, getReviewDecisionsMap, getAllEscalations } from './reviews.js';

export interface ChatTurn {
  sender: 'user' | 'bot';
  text: string;
}

function safeNum(v: any): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Dynamically computes project-wide statistics and retrieves targeted records
 * relevant to the user's current query and recent conversation history.
 */
export function buildChatContext(
  query: string,
  history: ChatTurn[],
  firesData: any[],
  facilitiesData: any[]
): string {
  const historical = getHistoricalContextData();
  const combinedText = [
    query,
    ...history.slice(-4).map((h) => h.text || ''),
  ]
    .join(' ')
    .toLowerCase();

  // ── 1. ACTIVE TACTICAL FIRES & EPISODES (fires.json) ──────────────────────
  const totalActiveFires = firesData.length;
  let frpSum = 0;
  let frpCount = 0;
  let maxFrp = -Infinity;
  let minFrp = Infinity;
  let minDate = '';
  let maxDate = '';

  const stateFireStats = new Map<
    string,
    { state: string; total: number; industrial: number; wildfire: number; critical: number; high: number; frpSum: number }
  >();
  const riskCounts: Record<string, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
  const sensorCounts: Record<string, number> = {};

  for (const f of firesData) {
    const frp = safeNum(f.frp);
    if (f.frp !== null && f.frp !== undefined && !Number.isNaN(Number(f.frp))) {
      frpSum += frp;
      frpCount++;
      if (frp > maxFrp) maxFrp = frp;
      if (frp < minFrp) minFrp = frp;
    }

    const d = (f.acq_date || '').trim();
    if (d) {
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }

    const r = (f.risk || 'LOW').toUpperCase();
    riskCounts[r] = (riskCounts[r] || 0) + 1;

    const sat = (f.satellite || 'VIIRS').trim();
    sensorCounts[sat] = (sensorCounts[sat] || 0) + 1;

    const st = (f.state || 'Unknown').trim();
    let entry = stateFireStats.get(st);
    if (!entry) {
      entry = { state: st, total: 0, industrial: 0, wildfire: 0, critical: 0, high: 0, frpSum: 0 };
      stateFireStats.set(st, entry);
    }
    entry.total++;
    if (f.category === 'wildfire') entry.wildfire++;
    else entry.industrial++;
    if (r === 'CRITICAL') entry.critical++;
    if (r === 'HIGH') entry.high++;
    entry.frpSum += frp;
  }

  const avgActiveFrp = frpCount > 0 ? Number((frpSum / frpCount).toFixed(2)) : 0;
  const stateFiresRanked = Array.from(stateFireStats.values())
    .sort((a, b) => b.total - a.total)
    .map((s, idx) => ({
      rank: idx + 1,
      state: s.state,
      totalDetections: s.total,
      industrialDetections: s.industrial,
      wildfireDetections: s.wildfire,
      criticalCount: s.critical,
      highCount: s.high,
      avgFrpMw: Number((s.frpSum / Math.max(1, s.total)).toFixed(2)),
    }));

  // ── 2. MONITORED INDUSTRIAL FACILITIES (facilities.json — Southern Zone) ──
  const totalFacilities = facilitiesData.length;
  const facStatusCounts: Record<string, number> = { EXCEEDANCE: 0, PERSISTENT: 0, NOMINAL: 0 };
  const stateFacStats = new Map<
    string,
    { state: string; facilityCount: number; exceedanceCount: number; persistentCount: number; totalFireCount: number; riskSum: number }
  >();
  const districtFacStats = new Map<
    string,
    { district: string; state: string; facilityCount: number; exceedanceCount: number; totalFireCount: number; maxRiskScore: number }
  >();

  for (const fac of facilitiesData) {
    const status = (fac.status || 'NOMINAL').toUpperCase();
    facStatusCounts[status] = (facStatusCounts[status] || 0) + 1;

    const st = (fac.state || 'Unknown').trim();
    const dist = (fac.district || 'Unknown').trim();
    const fires = safeNum(fac.fire_count);
    const risk = safeNum(fac.risk_score);

    let sEntry = stateFacStats.get(st);
    if (!sEntry) {
      sEntry = { state: st, facilityCount: 0, exceedanceCount: 0, persistentCount: 0, totalFireCount: 0, riskSum: 0 };
      stateFacStats.set(st, sEntry);
    }
    sEntry.facilityCount++;
    if (status === 'EXCEEDANCE') sEntry.exceedanceCount++;
    if (status === 'PERSISTENT') sEntry.persistentCount++;
    sEntry.totalFireCount += fires;
    sEntry.riskSum += risk;

    const distKey = `${dist}||${st}`;
    let dEntry = districtFacStats.get(distKey);
    if (!dEntry) {
      dEntry = { district: dist, state: st, facilityCount: 0, exceedanceCount: 0, totalFireCount: 0, maxRiskScore: 0 };
      districtFacStats.set(distKey, dEntry);
    }
    dEntry.facilityCount++;
    if (status === 'EXCEEDANCE') dEntry.exceedanceCount++;
    dEntry.totalFireCount += fires;
    if (risk > dEntry.maxRiskScore) dEntry.maxRiskScore = risk;
  }

  const stateFacsRanked = Array.from(stateFacStats.values())
    .sort((a, b) => b.totalFireCount - a.totalFireCount)
    .map((s, idx) => ({
      rank: idx + 1,
      state: s.state,
      facilities: s.facilityCount,
      exceedanceFacilities: s.exceedanceCount,
      persistentFacilities: s.persistentCount,
      totalFacilityFireDetections: s.totalFireCount,
      avgRiskScore: Number((s.riskSum / Math.max(1, s.facilityCount)).toFixed(1)),
    }));

  const topFacilitiesByDetections = [...facilitiesData]
    .sort((a, b) => safeNum(b.fire_count) - safeNum(a.fire_count))
    .slice(0, 10)
    .map((f, idx) => ({
      rank: idx + 1,
      id: (f.id || '').trim(),
      name: (f.name || '').trim(),
      type: (f.type || '').trim(),
      district: (f.district || '').trim(),
      state: (f.state || '').trim(),
      status: f.status,
      fire_count: safeNum(f.fire_count),
      risk_score: safeNum(f.risk_score),
      avg_frp_mw: safeNum(f.avg_frp),
      lat: f.lat,
      lng: f.lng,
    }));

  const topFacilitiesByRisk = [...facilitiesData]
    .sort((a, b) => safeNum(b.risk_score) - safeNum(a.risk_score))
    .slice(0, 10)
    .map((f, idx) => ({
      rank: idx + 1,
      id: (f.id || '').trim(),
      name: (f.name || '').trim(),
      type: (f.type || '').trim(),
      district: (f.district || '').trim(),
      state: (f.state || '').trim(),
      status: f.status,
      risk_score: safeNum(f.risk_score),
      fire_count: safeNum(f.fire_count),
      avg_frp_mw: safeNum(f.avg_frp),
    }));

  // ── 3. REVIEW QUEUE & PERSISTED DECISIONS (SQLite) ────────────────────────
  let reviewStats = { confirmedCount: 0, rejectedCount: 0, escalatedCount: 0, totalDecisions: 0, openEscalationsCount: 0 };
  let decisionsMap = new Map<string, any>();
  let escalations: any[] = [];
  try {
    reviewStats = getReviewStats();
    decisionsMap = getReviewDecisionsMap();
    escalations = getAllEscalations();
  } catch {
    // SQLite unavailable
  }

  // Default UI Review Queue loads top 200 episodes; backend holds all 5,646 fires
  const defaultQueueBatch = firesData.slice(0, 200);
  const pendingInLoadedBatch = defaultQueueBatch.filter((f) => !decisionsMap.has(f.id)).length;
  const totalPendingAllFires = Math.max(0, totalActiveFires - reviewStats.totalDecisions);

  const highConfidencePending = firesData
    .filter((f) => !decisionsMap.has(f.id) && (f.risk === 'CRITICAL' || f.risk === 'HIGH'))
    .slice(0, 5)
    .map((f) => ({
      id: f.id,
      title: f.title,
      state: f.state,
      risk: f.risk,
      frp_mw: f.frp,
      confidence: f.confidence,
      acq_date: f.acq_date,
    }));

  // ── 4. HISTORICAL 2019–2026 DATASET (167k detections, 51 candidates) ──────
  const annualTimeline = historical.annualAggregateTimeline;
  const monthlyTimeline = historical.monthlyAggregateTimeline;
  const peakYear = [...annualTimeline].sort((a, b) => b.detection_count - a.detection_count)[0] || null;
  const peakMonth = [...monthlyTimeline].sort((a, b) => b.detection_count - a.detection_count)[0] || null;

  const histTotalDetections = annualTimeline.reduce((acc, y) => acc + y.detection_count, 0);
  const histWeightedFrpSum = annualTimeline.reduce((acc, y) => acc + y.mean_frp * y.detection_count, 0);
  const histAvgFrp = histTotalDetections > 0 ? Number((histWeightedFrpSum / histTotalDetections).toFixed(2)) : 0;

  const topCandidates = [...historical.candidates]
    .sort((a, b) => b.total_detections - a.total_detections)
    .slice(0, 10)
    .map((c, idx) => ({
      rank: idx + 1,
      candidate_id: c.candidate_id,
      total_detections: c.total_detections,
      max_distinct_days: c.max_distinct_days,
      nearest_facility_name: c.nearest_facility_name,
      nearest_state: c.nearest_state,
      nearest_district: c.nearest_district,
      nearest_distance_km: c.nearest_distance_km,
      review_category: c.review_category,
    }));

  // ── 5. TARGETED ENTITY / DATE / STATE RETRIEVAL FROM QUERY + HISTORY ──────
  const targetedFindings: Record<string, any> = {};

  // 5a. State-specific deep dive (if any state mentioned in query or recent history)
  const knownStates = [
    'karnataka',
    'telangana',
    'andhra',
    'tamil nadu',
    'kerala',
    'chhattisgarh',
    'odisha',
    'madhya pradesh',
    'uttar pradesh',
  ];
  const matchedStates = knownStates.filter((st) => combinedText.includes(st));
  if (matchedStates.length > 0) {
    targetedFindings.matchedStateDetails = matchedStates.map((stKey) => {
      const facsInState = facilitiesData
        .filter((f) => (f.state || '').toLowerCase().includes(stKey))
        .sort((a, b) => safeNum(b.fire_count) - safeNum(a.fire_count));
      const districtsInState = Array.from(districtFacStats.values())
        .filter((d) => d.state.toLowerCase().includes(stKey))
        .sort((a, b) => b.totalFireCount - a.totalFireCount)
        .slice(0, 8);
      const fireSummary = stateFiresRanked.find((s) => s.state.toLowerCase().includes(stKey)) || null;
      return {
        stateQuery: stKey,
        activeFireSummary: fireSummary,
        totalFacilitiesInState: facsInState.length,
        exceedanceFacilitiesInState: facsInState.filter((f) => f.status === 'EXCEEDANCE').length,
        topFacilitiesInState: facsInState.slice(0, 10).map((f) => ({
          id: (f.id || '').trim(),
          name: (f.name || '').trim(),
          district: (f.district || '').trim(),
          status: f.status,
          risk_score: f.risk_score,
          fire_count: f.fire_count,
          avg_frp: f.avg_frp,
        })),
        topDistrictsByFacilityFires: districtsInState,
      };
    });
  }

  // 5b. Specific Facility name/ID match
  const matchedFacilities = facilitiesData
    .filter((f) => {
      const name = (f.name || '').trim().toLowerCase();
      const id = (f.id || '').trim().toLowerCase();
      if (!name && !id) return false;
      if (id && combinedText.includes(id)) return true;
      const words = name.split(/\s+/).filter((w: string) => w.length >= 4);
      return words.some((w: string) => combinedText.includes(w) && !['power', 'plant', 'station', 'thermal', 'limited', 'india', 'terminal', 'refinery', 'steel', 'cement'].includes(w));
    })
    .slice(0, 8)
    .map((f) => ({
      id: (f.id || '').trim(),
      name: (f.name || '').trim(),
      type: (f.type || '').trim(),
      district: (f.district || '').trim(),
      state: (f.state || '').trim(),
      lat: f.lat,
      lng: f.lng,
      status: f.status,
      risk_score: f.risk_score,
      fire_count: f.fire_count,
      avg_frp_mw: f.avg_frp,
    }));
  if (matchedFacilities.length > 0) {
    targetedFindings.matchedFacilities = matchedFacilities;
  }

  // 5c. Specific Episode ID match (e.g., EP-2026-00000)
  const epMatches = combinedText.match(/ep-\d{4}-\d+/gi);
  if (epMatches && epMatches.length > 0) {
    const epIds = Array.from(new Set(epMatches.map((m) => m.toUpperCase())));
    targetedFindings.matchedEpisodes = epIds
      .map((id) => {
        const fire = firesData.find((f) => f.id === id);
        if (!fire) return null;
        const dec = decisionsMap.get(id);
        return {
          ...fire,
          reviewStatus: dec?.status || 'AWAITING VERIFICATION',
          groundTruthClassification: dec?.classification || null,
          reviewNotes: dec?.notes || null,
        };
      })
      .filter(Boolean);
  }

  // 5d. Date range filter if user specifies YYYY-MM-DD to YYYY-MM-DD
  const dateMatches = query.match(/\d{4}-\d{2}-\d{2}/g);
  if (dateMatches && dateMatches.length >= 2) {
    const [d1, d2] = [dateMatches[0], dateMatches[1]].sort();
    const inRange = firesData.filter((f) => f.acq_date >= d1 && f.acq_date <= d2);
    const rangeFrpAvg =
      inRange.length > 0
        ? Number((inRange.reduce((acc, f) => acc + safeNum(f.frp), 0) / inRange.length).toFixed(2))
        : 0;
    targetedFindings.dateRangeQuery = {
      startDate: d1,
      endDate: d2,
      activeFiresCount: inRange.length,
      avgFrpMw: rangeFrpAvg,
    };
  }

  // 5e. Year-specific monthly breakdown if specific year(s) mentioned (2019-2026)
  const yearMatches = combinedText.match(/\b(2019|2020|2021|2022|2023|2024|2025|2026)\b/g);
  if (yearMatches && yearMatches.length > 0) {
    const uniqueYears = Array.from(new Set(yearMatches.map((y) => parseInt(y, 10))));
    targetedFindings.requestedYearsMonthly = uniqueYears.map((yr) => ({
      year: yr,
      annualSummary: annualTimeline.find((a) => a.year === yr) || null,
      months: monthlyTimeline
        .filter((m) => m.year_month.startsWith(`${yr}-`))
        .map((m) => ({ year_month: m.year_month, detections: m.detection_count, mean_frp: m.mean_frp })),
    }));
  }

  const contextPayload = {
    activeTacticalDataset: {
      description: 'Sampled active/recent VIIRS thermal detections (fires.json) & Southern Zone industrial registry (facilities.json)',
      totalActiveFireEpisodes: totalActiveFires,
      dateRange: { start: minDate, end: maxDate },
      averageFrpMw: avgActiveFrp,
      minFrpMw: minFrp === Infinity ? 0 : minFrp,
      maxFrpMw: maxFrp === -Infinity ? 0 : maxFrp,
      riskLevelCounts: riskCounts,
      sensorCounts,
      stateWiseActiveFiresRanked: stateFiresRanked,
    },
    monitoredIndustrialFacilities: {
      totalSouthernZoneFacilities: totalFacilities,
      statusCounts: facStatusCounts,
      stateWiseFacilitiesRanked: stateFacsRanked,
      top10FacilitiesByFireDetections: topFacilitiesByDetections,
      top10FacilitiesByRiskScore: topFacilitiesByRisk,
      nationalInventoryTotalRecords: historical.facilityInventory.length,
    },
    reviewQueueStatus: {
      defaultLoadedQueueSize: defaultQueueBatch.length,
      pendingInDefaultLoadedQueue: pendingInLoadedBatch,
      totalPendingAcrossAll5646Fires: totalPendingAllFires,
      confirmedInDatabase: reviewStats.confirmedCount,
      rejectedGlintInDatabase: reviewStats.rejectedCount,
      escalatedInDatabase: reviewStats.escalatedCount,
      openEscalations: reviewStats.openEscalationsCount,
      sampleHighPriorityPending: highConfidencePending,
      recentEscalations: escalations.slice(0, 5),
    },
    historical2019to2026Dataset: {
      description: 'Multi-year persistent thermal cell archive (2019-01-01 to 2026-09-04, detections.db & candidate CSVs)',
      totalHistoricalDetections: historical.metadata?.persistent_cell_detections || histTotalDetections,
      totalCandidateGroups: historical.candidates.length,
      averageHistoricalFrpMw: histAvgFrp,
      peakYear,
      peakMonth,
      annualTimeline2019to2026: annualTimeline,
      top10CandidateGroups: topCandidates,
    },
    targetedQueryMatches: targetedFindings,
  };

  return JSON.stringify(contextPayload, null, 2);
}
