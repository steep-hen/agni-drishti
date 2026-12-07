import React, { useState, useEffect, lazy, Suspense } from 'react';
import { ScreenTab, ThermalEpisode, IndustrialFacility, AnalystUser } from './types';
import { CURRENT_ANALYST } from './data/generatedData';
import { ThemeProvider } from './lib/theme';
import { Header } from './components/Header';
import { DispatchAlertModal } from './components/DispatchAlertModal';

// Lazy-load all heavy screens — each only loads when first visited
const HistoricalDashboardScreen = lazy(() => import('./components/HistoricalDashboardScreen').then(m => ({ default: m.HistoricalDashboardScreen })));
const MapDashboardScreen = lazy(() => import('./components/MapDashboardScreen').then(m => ({ default: m.MapDashboardScreen })));
const ReviewQueueScreen = lazy(() => import('./components/ReviewQueueScreen').then(m => ({ default: m.ReviewQueueScreen })));
const EpisodesTableScreen = lazy(() => import('./components/EpisodesTableScreen').then(m => ({ default: m.EpisodesTableScreen })));
const FacilitiesDirectoryScreen = lazy(() => import('./components/FacilitiesDirectoryScreen').then(m => ({ default: m.FacilitiesDirectoryScreen })));
const AnalyticsTrendsScreen = lazy(() => import('./components/AnalyticsTrendsScreen').then(m => ({ default: m.AnalyticsTrendsScreen })));
const AuthScreen = lazy(() => import('./components/AuthScreen').then(m => ({ default: m.AuthScreen })));
const LoginModal = lazy(() => import('./components/LoginModal').then(m => ({ default: m.LoginModal })));
const SearchModal = lazy(() => import('./components/SearchModal').then(m => ({ default: m.SearchModal })));
import { OfficerChatbot } from './components/OfficerChatbot';
import { API } from './lib/api';
import rawFacilitiesData from './data/facilitiesData.json';

const LoadingScreen = () => (
  <div className="flex items-center justify-center h-64">
    <div className="flex flex-col items-center gap-3">
      <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      <span className="text-muted-foreground text-xs font-medium">Loading module...</span>
    </div>
  </div>
);

// Compute deterministic, facility-specific industrial thermal metrics
function computeFacilityThermalSpecs(f: any) {
  const idStr = String(f.id || '').trim();
  const positiveHash = Math.abs(idStr.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 0));
  const type = String(f.type || '').toLowerCase();
  const risk = typeof f.risk_score === 'number' ? f.risk_score : 50;
  const status = String(f.status || '').trim().toUpperCase();

  // 1. Nominal FRP Cap (Permit Threshold) in MW by facility type & size
  let nominalCap = 600;
  if (type.includes('thermal') || type.includes('power')) {
    nominalCap = 500 + (positiveHash % 10) * 100; // 500 - 1400 MW
  } else if (type.includes('refinery') || type.includes('petro')) {
    nominalCap = 400 + (positiveHash % 6) * 100; // 400 - 900 MW
  } else if (type.includes('steel') || type.includes('cement')) {
    nominalCap = 300 + (positiveHash % 5) * 100; // 300 - 700 MW
  } else {
    nominalCap = 150 + (positiveHash % 6) * 50;  // 150 - 400 MW
  }

  // 2. Baseline Operating MW (45% - 65% of permit cap)
  const baselineRatio = 0.45 + ((positiveHash % 20) / 100);
  const baselineOperating = Math.round(nominalCap * baselineRatio);

  // 3. Peak Radiance (12m) in MW based on regulatory status
  let peakMw: number;
  if (status === 'EXCEEDANCE') {
    const exceedanceRatio = 1.15 + (risk / 100) * 0.40;
    peakMw = Math.round(nominalCap * exceedanceRatio);
  } else if (status === 'PERSISTENT') {
    const persistentRatio = 0.92 + ((positiveHash % 14) / 100);
    peakMw = Math.round(nominalCap * persistentRatio);
  } else {
    const nominalRatio = 0.50 + ((positiveHash % 28) / 100);
    peakMw = Math.round(nominalCap * nominalRatio);
  }

  // 4. Realistic monitored optical stacks
  const stackOptions = ['2 Stacks', '3 Stacks', '4 Stacks', '6 Stacks', '8 Stacks'];
  const registeredStacks = stackOptions[positiveHash % stackOptions.length];

  // 5. 12-Month Monthly FRP Profile
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const peakMonthIdx = positiveHash % 12;
  const monthlyFRP = months.map((month, i) => {
    const dist = Math.min(Math.abs(i - peakMonthIdx), 12 - Math.abs(i - peakMonthIdx));
    const noise = Math.sin((positiveHash + i * 5) * 0.7) * 0.12;
    let val: number;
    if (dist === 0) {
      val = peakMw;
    } else if (dist === 1) {
      val = Math.round(baselineOperating + (peakMw - baselineOperating) * 0.65 + noise * 25);
    } else if (dist === 2) {
      val = Math.round(baselineOperating + (peakMw - baselineOperating) * 0.30 + noise * 15);
    } else {
      val = Math.max(15, Math.round(baselineOperating * (1 + noise)));
    }
    return {
      month,
      value: val,
      limit: nominalCap,
    };
  });

  return {
    nominalCap,
    baselineOperating,
    peakMw,
    registeredStacks,
    monthlyFRP,
  };
}

function mapRawFacility(f: any): IndustrialFacility {
  const specs = computeFacilityThermalSpecs(f);
  return {
    id: (f.id || '').trim(),
    name: (f.name || '').trim(),
    shortName: (f.name || '').trim().substring(0, 30),
    category: f.type?.includes('thermal') || f.type?.includes('power') ? 'Thermal' : 'Refineries',
    stateZone: (f.state || '').trim(),
    district: (f.district || '').trim(),
    coordinates: {
      lat: Number(f.lat),
      lng: Number(f.lng),
      latStr: `${Number(f.lat).toFixed(4)}° N`,
      lngStr: `${Number(f.lng).toFixed(4)}° E`,
    },
    bufferRadiusKm: 5.0,
    status: f.status,
    linkedEpisodesCount: f.fire_count,
    baselineOperatingMw: specs.baselineOperating,
    peakFrp12mMw: specs.peakMw,
    nominalFrpCapMw: specs.nominalCap,
    registeredStacks: specs.registeredStacks,
    bufferOverlaps: `Risk Score: ${f.risk_score}`,
    satelliteFeed: { orbitPass: '12:00 UTC', fov: '5.0 KM²', target: 'MAIN', coreTemp: 'N/A', sensor: 'VIIRS', calibration: 'STD', imageUrl: '' },
    cctvFeed: { title: 'GROUND TRUTH', exceedanceStatus: f.status, flameVelocity: 'N/A', stackHeight: 'N/A', analytics: 'Risk Engine', plumeDispersion: 'N/A', imageUrl: '' },
    monthlyFRP: specs.monthlyFRP,
    recentDetections: [],
  };
}

function mapRawFireToEpisode(f: any, dec?: any): ThermalEpisode {
  const savedStatus = (f.reviewStatus || dec?.status || 'AWAITING VERIFICATION') as ThermalEpisode['status'];
  const savedConf = f.reviewConfidence ?? dec?.confidence ?? f.confidence;
  const savedNotes = f.reviewNotes ?? dec?.notes ?? undefined;
  const savedClass = f.groundTruthClassification ?? dec?.classification ?? undefined;
  const savedRejectReason = f.rejectionReason ?? dec?.rejection_reason ?? undefined;
  const mlLabel = savedStatus === 'REJECTED_GLINT'
    ? (savedRejectReason || 'Solar Glint (Rejected)')
    : (f.classification || 'UNKNOWN').toUpperCase();

  return {
    id: f.id,
    title: f.title,
    districtState: f.state || 'Southern Zone',
    coordinates: {
      lat: f.lat,
      lng: f.lng,
      latStr: `${f.lat.toFixed(4)}° N`,
      lngStr: `${f.lng.toFixed(4)}° E`,
    },
    sensorPlatform: f.satellite || 'VIIRS SNPP',
    firstDetectedUtc: `${f.acq_date} UTC`,
    timelineAge: 'Active (Recent)',
    relativeTime: 'Recent',
    radiantHeatMw: f.frp,
    frpPeakMw: f.frp,
    mlInference: mlLabel,
    confidence: savedConf,
    riskLevel: f.risk,
    urgencyTier: f.risk === 'CRITICAL' ? 'TIER 1 - IMMEDIATE' : f.risk === 'HIGH' ? 'TIER 2 - PRIORITY' : 'ROUTINE',
    ppacProximityKm: f.dist_km,
    status: savedStatus,
    groundTruthClassification: savedClass,
    notes: savedNotes,
    directAlertSent: f.directAlertSent ?? Boolean(dec?.direct_alert_sent),
    decisionTimestamp: f.decisionTimestamp ?? dec?.decision_timestamp,
    rejectionReason: savedRejectReason,
    escalationReason: f.escalationReason,
    escalatedAt: f.escalatedAt,
    escalatedTo: f.escalatedTo,
    topoData: {
      frontAdvance: 'N/A',
      perimeter: `${f.dist_km} km`,
      elevation: 'Unknown',
      landCoverMatrix: `Dominant: ${f.lulc_dominant}`,
      flameFrontWidth: 'N/A',
      imageUrl: '',
    },
    thermalData: {
      temperatureRange: 'SLSTR TIR',
      contrast: `${f.frp} MW`,
      facilityBufferCheck: `${f.dist_km} km`,
      imageUrl: '',
    },
    lulcData: {
      dominantClass: f.lulc_dominant,
      cropsPct: f.lulc_crops,
      treesPct: f.lulc_trees,
      urbanPct: f.lulc_urban,
      rangelandPct: f.lulc_rangeland,
    },
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ScreenTab>('historical');
  const [episodes, setEpisodes] = useState<ThermalEpisode[]>([]);
  const [prioritizedEpisodeId, setPrioritizedEpisodeId] = useState<string | null>(null);
  const [escalations, setEscalations] = useState<any[]>([]);
  const [reviewStats, setReviewStats] = useState<{
    confirmedCount: number;
    rejectedCount: number;
    escalatedCount: number;
    totalDecisions: number;
    openEscalationsCount: number;
  }>({
    confirmedCount: 0,
    rejectedCount: 0,
    escalatedCount: 0,
    totalDecisions: 0,
    openEscalationsCount: 0,
  });
  const [facilities, setFacilities] = useState<IndustrialFacility[]>(() => rawFacilitiesData.map(mapRawFacility));
  const [analyst, setAnalyst] = useState<AnalystUser>(CURRENT_ANALYST);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedMapTarget, setSelectedMapTarget] = useState<{
    id: string;
    lat: number;
    lng: number;
    risk: string;
    category: string;
    frp: number;
    title: string;
  } | null>(null);

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isLoginOpen, setIsLoginOpen] = useState(false);
  const [dispatchModalData, setDispatchModalData] = useState<{
    isOpen: boolean;
    episode: ThermalEpisode | null;
    classification: string;
    confidence: number;
  }>({ isOpen: false, episode: null, classification: '', confidence: 95 });

  // Fetch initial data from the backend API
  useEffect(() => {
    const load = async () => {
      try {
        const [firesRes, facsRes, reviewsRes] = await Promise.all([
          fetch(`${API}/fires?limit=200`),
          fetch(`${API}/facilities?limit=208`),
          fetch(`${API}/reviews`),
        ]);

        let decisionMap = new Map<string, any>();
        if (reviewsRes.ok) {
          const revData = await reviewsRes.json();
          if (Array.isArray(revData.decisions)) {
            for (const d of revData.decisions) {
              decisionMap.set(d.episode_id, d);
            }
          }
          if (Array.isArray(revData.escalations)) {
            setEscalations(revData.escalations);
          }
          if (revData.stats) {
            setReviewStats(revData.stats);
          }
        }

        if (firesRes.ok) {
          const data = await firesRes.json();
          const eps: ThermalEpisode[] = data.items.map((f: any) =>
            mapRawFireToEpisode(f, decisionMap.get(f.id))
          );
          setEpisodes(eps);
        }

        if (facsRes.ok) {
          const data = await facsRes.json();
          const facs: IndustrialFacility[] = data.items.map(mapRawFacility);
          setFacilities(facs);
        }
      } catch (err) {
        console.warn('API server not reachable, using empty data. Run: npm run server');
      } finally {
        setIsLoading(false);
      }
    };
    load();
  }, []);

  const handleConfirmEpisode = async (
    id: string,
    classification: string,
    confidence: number,
    notes: string,
    directAlert: boolean
  ): Promise<{ ok: boolean; error?: string }> => {
    const ep = episodes.find((e) => e.id === id);
    if (!ep) return { ok: false, error: 'Episode not found' };
    try {
      const res = await fetch(`${API}/reviews/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          episodeId: id,
          classification,
          confidence,
          notes,
          directAlert,
          analystId: analyst.name || 'ANALYST',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { ok: false, error: data.error || 'Failed to save confirmation to database' };
      }

      setEpisodes((prev) =>
        prev.map((e) =>
          e.id === id
            ? {
                ...e,
                status: 'CONFIRMED',
                groundTruthClassification: data.decision.classification,
                confidence: data.decision.confidence,
                notes: data.decision.notes,
                directAlertSent: Boolean(data.decision.direct_alert_sent),
                decisionTimestamp: data.decision.decision_timestamp,
              }
            : e
        )
      );
      setEscalations((prev) =>
        prev.map((esc) => (esc.episode_id === id && esc.status === 'OPEN' ? { ...esc, status: 'RESOLVED' } : esc))
      );
      if (data.stats) setReviewStats(data.stats);
      if (directAlert) {
        setDispatchModalData({ isOpen: true, episode: ep, classification, confidence });
      }
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error while saving confirmation' };
    }
  };

  const handleRejectGlint = async (
    id: string,
    reason?: string,
    confidence?: number,
    notes?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await fetch(`${API}/reviews/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          episodeId: id,
          reason: reason || 'Sensor Glint — Solar Artifact (Rejected)',
          confidence: confidence ?? 5,
          notes: notes || '',
          analystId: analyst.name || 'ANALYST',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { ok: false, error: data.error || 'Failed to save rejection to database' };
      }

      setEpisodes((prev) =>
        prev.map((e) =>
          e.id === id
            ? {
                ...e,
                status: 'REJECTED_GLINT',
                confidence: data.decision.confidence ?? 5,
                mlInference: data.decision.rejection_reason || 'Solar Glint (Rejected)',
                notes: data.decision.notes,
                rejectionReason: data.decision.rejection_reason,
                decisionTimestamp: data.decision.decision_timestamp,
              }
            : e
        )
      );
      setEscalations((prev) =>
        prev.map((esc) => (esc.episode_id === id && esc.status === 'OPEN' ? { ...esc, status: 'RESOLVED' } : esc))
      );
      if (data.stats) setReviewStats(data.stats);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error while saving rejection' };
    }
  };

  const handleRequestSecondReview = async (
    id: string,
    reason: string,
    notes?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await fetch(`${API}/reviews/escalate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          episodeId: id,
          reason,
          notes: notes || reason,
          escalatedBy: analyst.name || 'ANALYST',
          escalatedTo: 'Senior Imagery Specialist',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { ok: false, error: data.error || 'Failed to escalate incident in database' };
      }

      setEpisodes((prev) =>
        prev.map((e) =>
          e.id === id
            ? {
                ...e,
                status: 'ESCALATED',
                notes: data.decision.notes,
                escalationReason: data.escalation.escalation_reason,
                escalatedAt: data.escalation.escalated_at,
                escalatedTo: data.escalation.escalated_to,
                decisionTimestamp: data.decision.decision_timestamp,
              }
            : e
        )
      );
      if (data.escalation) {
        setEscalations((prev) => [data.escalation, ...prev]);
      }
      if (data.stats) setReviewStats(data.stats);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error while escalating incident' };
    }
  };

  const handleSelectEpisodeToReview = async (id: string) => {
    setPrioritizedEpisodeId(id);
    setActiveTab('review');

    // If already in loaded episodes, move to top without duplicating or altering status
    const exists = episodes.some((e) => e.id === id);
    if (exists) {
      setEpisodes((prev) => {
        const target = prev.find((e) => e.id === id);
        if (!target) return prev;
        return [target, ...prev.filter((e) => e.id !== id)];
      });
      return;
    }

    // Otherwise fetch full fire record from backend (e.g. map markers beyond first 200)
    try {
      const res = await fetch(`${API}/fires/${encodeURIComponent(id)}`);
      if (res.ok) {
        const f = await res.json();
        const mapped = mapRawFireToEpisode(f);
        setEpisodes((prev) => {
          const filtered = prev.filter((e) => e.id !== mapped.id);
          return [mapped, ...filtered];
        });
      }
    } catch {
      // ignore if offline
    }
  };
  const handleSelectEpisodeForMap = (id: string) => {
    // 1. Look up in loaded episodes
    const ep = episodes.find((e) => e.id === id);
    if (ep) {
      setSelectedMapTarget({
        id: ep.id,
        lat: ep.coordinates.lat,
        lng: ep.coordinates.lng,
        risk: ep.riskLevel,
        category: ep.mlInference.toLowerCase(),
        frp: ep.radiantHeatMw,
        title: ep.title,
      });
      setActiveTab('map');
      return;
    }

    // 2. Look up in loaded facilities
    const fac = facilities.find((f) => f.id === id);
    if (fac) {
      setSelectedMapTarget({
        id: fac.id,
        lat: fac.coordinates.lat,
        lng: fac.coordinates.lng,
        risk: 'CRITICAL',
        category: fac.category.toLowerCase(),
        frp: fac.peakFrp12mMw || 100,
        title: fac.name,
      });
      setActiveTab('map');
      return;
    }

    // 3. Fallback: fetch from API by ID
    fetch(`${API}/fires?search=${encodeURIComponent(id)}&limit=1`)
      .then((r) => r.json())
      .then((data) => {
        if (data.items && data.items.length > 0) {
          const f = data.items[0];
          setSelectedMapTarget({
            id: f.id,
            lat: f.lat,
            lng: f.lng,
            risk: f.risk || 'HIGH',
            category: (f.classification || 'refinery').toLowerCase(),
            frp: f.frp || 0,
            title: f.title || `Anomaly ${f.id}`,
          });
        }
      })
      .catch(() => {});

    setActiveTab('map');
  };
  const handleOpenFacilityDossier = (_facilityId?: string) => setActiveTab('facilities');
  const pendingReviewCount = episodes.filter((e) => e.status === 'AWAITING VERIFICATION').length;

  return (
    <ThemeProvider>
      <div className="min-h-screen bg-background text-foreground flex flex-col antialiased selection:bg-primary/20 selection:text-primary">
        <Header
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          reviewCount={pendingReviewCount}
          analyst={analyst}
          onOpenSearch={() => setIsSearchOpen(true)}
          onOpenLogin={() => setIsLoginOpen(true)}
        />

        <main className="flex-1 w-full pb-12">
          {isLoading ? (
            <LoadingScreen />
          ) : (
            <Suspense fallback={<LoadingScreen />}>
              {activeTab === 'historical' && (
                <HistoricalDashboardScreen
                  onInspectEpisode={handleSelectEpisodeToReview}
                  onOpenTacticalMap={() => setActiveTab('map')}
                />
              )}
              {activeTab === 'auth' && (
                <AuthScreen
                  currentAnalyst={analyst}
                  onLoginSuccess={(a) => setAnalyst(a)}
                  onNavigateToConsole={(tab) => setActiveTab(tab || 'review')}
                />
              )}
              {activeTab === 'review' && (
                <ReviewQueueScreen
                  episodes={episodes}
                  escalations={escalations}
                  reviewStats={reviewStats}
                  prioritizedEpisodeId={prioritizedEpisodeId}
                  onConfirmEpisode={handleConfirmEpisode}
                  onRejectGlint={handleRejectGlint}
                  onRequestSecondReview={handleRequestSecondReview}
                  onSelectEpisodeForMap={handleSelectEpisodeForMap}
                />
              )}
              {activeTab === 'episodes' && (
                <EpisodesTableScreen
                  episodes={episodes}
                  onSelectEpisodeToReview={handleSelectEpisodeToReview}
                  onSelectEpisodeForMap={handleSelectEpisodeForMap}
                />
              )}
              {activeTab === 'facilities' && (
                <FacilitiesDirectoryScreen
                  facilities={facilities}
                  onInspectEpisode={handleSelectEpisodeToReview}
                  onOpenMapForFacility={handleSelectEpisodeForMap}
                />
              )}
              {activeTab === 'analytics' && (
                <AnalyticsTrendsScreen
                  onOpenReviewQueue={() => setActiveTab('review')}
                  onInspectEpisode={handleSelectEpisodeToReview}
                />
              )}
              {activeTab === 'map' && (
                <MapDashboardScreen
                  episodes={episodes}
                  onSelectEpisodeToReview={handleSelectEpisodeToReview}
                  onOpenFacilityDossier={handleOpenFacilityDossier}
                  targetHotspot={selectedMapTarget}
                  onClearTargetHotspot={() => setSelectedMapTarget(null)}
                />
              )}
            </Suspense>
          )}
        </main>

        <Suspense fallback={null}>
          <SearchModal
            isOpen={isSearchOpen}
            onClose={() => setIsSearchOpen(false)}
            episodes={episodes}
            facilities={facilities}
            onSelectEpisode={handleSelectEpisodeToReview}
            onSelectFacility={handleOpenFacilityDossier}
            setActiveTab={setActiveTab}
          />
          <LoginModal
            isOpen={isLoginOpen}
            onClose={() => setIsLoginOpen(false)}
            currentAnalyst={analyst}
            onLoginSuccess={(a) => setAnalyst(a)}
          />
        </Suspense>

        <OfficerChatbot
          facilities={facilities}
          episodes={episodes}
          onNavigateToTab={setActiveTab}
          onOpenFacilityDossier={handleOpenFacilityDossier}
          onOpenMapForFacility={handleSelectEpisodeForMap}
        />

        <DispatchAlertModal
          isOpen={dispatchModalData.isOpen}
          onClose={() => setDispatchModalData((p) => ({ ...p, isOpen: false }))}
          episode={dispatchModalData.episode}
          classification={dispatchModalData.classification}
          confidence={dispatchModalData.confidence}
        />
      </div>
    </ThemeProvider>
  );
}
