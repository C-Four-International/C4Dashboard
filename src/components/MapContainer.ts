/**
 * MapContainer - Conditional map renderer
 * Renders DeckGLMap (WebGL) on desktop, fallback to D3/SVG MapComponent on mobile
 */
import { isMobileDevice } from '@/utils';
import { MapComponent } from './Map';
import {
  DeckGLMap,
  type DeckMapView,
  type CountryClickPayload,
  type MapReplayState,
  type ReplayTimelineSummary,
  type MapSearchableItem,
  type MapLayerDefinition,
  type MapLocationTarget,
} from './DeckGLMap';
export type { MapReplayState, ReplayTimelineSummary, MapSearchableItem, MapLayerDefinition, MapLocationTarget };
import type { MilitaryReplayFrame } from '@/services/military-replay';
import type { ShipTrafficReplayFrame } from '@/services/ship-traffic-replay';
import { MobileLayerPicker } from './MobileLayerPicker';
import type {
  MapLayers,
  Hotspot,
  NewsItem,
  InternetOutage,
  RelatedAsset,
  AssetType,
  AisDisruptionEvent,
  AisDensityZone,
  CableAdvisory,
  RepairShip,
  SocialUnrestEvent,
  MilitaryFlight,
  MilitaryVessel,
  MilitaryFlightCluster,
  MilitaryVesselCluster,
  NaturalEvent,
  UcdpGeoEvent,
  HumanConflictEvent,
  CyberThreat,
  CableHealthRecord,
} from '@/types';
import type { AirportDelayAlert } from '@/services/aviation';
import type { FaaNotam } from '@/services/notams';
import type { DisplacementFlow } from '@/services/displacement';
import type { RadiationStation } from '@/services/radiation';
import type { DiseaseOutbreak } from '@/services/outbreaks';
import type { Earthquake } from '@/services/earthquakes';
import type { ClimateAnomaly } from '@/services/climate';
import type { WeatherAlert } from '@/services/weather';
import type { PositiveGeoEvent } from '@/services/positive-events-geo';
import type { KindnessPoint } from '@/services/kindness-data';
import type { HappinessData } from '@/services/happiness-data';
import type { SpeciesRecovery } from '@/services/conservation-data';
import type { RenewableInstallation } from '@/services/renewable-installations';

export type TimeRange = '1h' | '6h' | '24h' | '48h' | '7d' | 'all';
export type MapView = 'global' | 'america' | 'mena' | 'eu' | 'asia' | 'latam' | 'africa' | 'oceania';

export interface MapContainerState {
  zoom: number;
  pan: { x: number; y: number };
  view: MapView;
  layers: MapLayers;
  timeRange: TimeRange;
}

interface TechEventMarker {
  id: string;
  title: string;
  location: string;
  lat: number;
  lng: number;
  country: string;
  startDate: string;
  endDate: string;
  url: string | null;
  daysUntil: number;
}

/**
 * Unified map interface that delegates to either DeckGLMap or MapComponent
 * based on device capabilities
 */
export class MapContainer {
  private container: HTMLElement;
  private isMobile: boolean;
  private deckGLMap: DeckGLMap | null = null;
  private svgMap: MapComponent | null = null;
  private initialState: MapContainerState;
  private useDeckGL: boolean;
  private mobileLayerPicker: MobileLayerPicker | null = null;
  private onLayerChangeCallback: ((layer: keyof MapLayers, enabled: boolean, source: 'user' | 'programmatic') => void) | null = null;

  constructor(container: HTMLElement, initialState: MapContainerState) {
    this.container = container;
    this.initialState = initialState;
    this.isMobile = isMobileDevice();

    // Use deck.gl on desktop with WebGL support, SVG on mobile
    this.useDeckGL = !this.isMobile && this.hasWebGLSupport();

    this.init();
  }

  private hasWebGLSupport(): boolean {
    try {
      const canvas = document.createElement('canvas');
      // deck.gl + maplibre rely on WebGL2 features in desktop mode.
      // Some Linux WebKitGTK builds expose only WebGL1, which can lead to
      // an empty/black render surface instead of a usable map.
      const gl2 = canvas.getContext('webgl2');
      return !!gl2;
    } catch {
      return false;
    }
  }

  private initSvgMap(logMessage: string): void {
    console.log(logMessage);
    this.useDeckGL = false;
    this.deckGLMap = null;
    this.container.classList.remove('deckgl-mode');
    this.container.classList.add('svg-mode');
    // DeckGLMap mutates DOM early during construction. If initialization throws,
    // clear partial deck.gl nodes before creating the SVG fallback.
    this.container.innerHTML = '';
    this.svgMap = new MapComponent(this.container, this.initialState);
  }

  private initMobileLayerPicker(): void {
    try {
      this.mobileLayerPicker = new MobileLayerPicker({
        container: this.container,
        initialLayers: this.getState().layers,
        onLayerToggle: (layer) => {
          this.toggleLayer(layer, 'user');
        },
        onResetLayers: (layers) => {
          this.setLayers(layers);
          if (this.onLayerChangeCallback) {
            Object.entries(layers).forEach(([k, v]) => {
              this.onLayerChangeCallback?.(k as keyof MapLayers, v, 'user');
            });
          }
        },
      });
    } catch (err) {
      console.warn('[MapContainer] Failed to initialize mobile layer picker:', err);
    }
  }

  private init(): void {
    if (this.useDeckGL) {
      console.log('[MapContainer] Initializing deck.gl map (desktop mode)');
      try {
        this.container.classList.add('deckgl-mode');
        this.deckGLMap = new DeckGLMap(this.container, {
          ...this.initialState,
          view: this.initialState.view as DeckMapView,
        });
      } catch (error) {
        console.warn('[MapContainer] DeckGL initialization failed, falling back to SVG map', error);
        this.initSvgMap('[MapContainer] Initializing SVG map (DeckGL fallback mode)');
      }
    } else {
      this.initSvgMap('[MapContainer] Initializing SVG map (mobile/fallback mode)');
    }

    this.initMobileLayerPicker();
  }

  // Unified public API - delegates to active map implementation
  public render(): void {
    if (this.useDeckGL) {
      this.deckGLMap?.render();
    } else {
      this.svgMap?.render();
    }
  }

  public setView(view: MapView): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setView(view as DeckMapView);
    } else {
      this.svgMap?.setView(view);
    }
  }

  public setZoom(zoom: number): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setZoom(zoom);
    } else {
      this.svgMap?.setZoom(zoom);
    }
  }

  public setCenter(lat: number, lon: number, zoom?: number): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setCenter(lat, lon, zoom);
    } else {
      this.svgMap?.setCenter(lat, lon);
      if (zoom != null) this.svgMap?.setZoom(zoom);
    }
  }

  public getCenter(): { lat: number; lon: number } | null {
    if (this.useDeckGL) {
      return this.deckGLMap?.getCenter() ?? null;
    }
    return this.svgMap?.getCenter() ?? null;
  }

  public setTimeRange(range: TimeRange): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setTimeRange(range);
    } else {
      this.svgMap?.setTimeRange(range);
    }
  }

  public getTimeRange(): TimeRange {
    if (this.useDeckGL) {
      return this.deckGLMap?.getTimeRange() ?? '7d';
    }
    return this.svgMap?.getTimeRange() ?? '7d';
  }

  public setLayers(layers: MapLayers): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setLayers(layers);
    } else {
      this.svgMap?.setLayers(layers);
    }
    this.mobileLayerPicker?.setLayers(layers);
  }

  public toggleLayer(layer: keyof MapLayers, source: 'user' | 'programmatic' = 'user'): void {
    if (this.useDeckGL) {
      this.deckGLMap?.toggleLayer(layer);
    } else {
      this.svgMap?.toggleLayer(layer, source);
    }
    this.mobileLayerPicker?.setLayers(this.getState().layers);
  }

  public getState(): MapContainerState {
    if (this.useDeckGL) {
      const state = this.deckGLMap?.getState();
      return state ? { ...state, view: state.view as MapView } : this.initialState;
    }
    return this.svgMap?.getState() ?? this.initialState;
  }

  // Data setters
  public setEarthquakes(earthquakes: Earthquake[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setEarthquakes(earthquakes);
    } else {
      this.svgMap?.setEarthquakes(earthquakes);
    }
  }

  public setWeatherAlerts(alerts: WeatherAlert[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setWeatherAlerts(alerts);
    } else {
      this.svgMap?.setWeatherAlerts(alerts);
    }
  }

  public setOutages(outages: InternetOutage[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setOutages(outages);
    } else {
      this.svgMap?.setOutages(outages);
    }
  }

  public setAisData(disruptions: AisDisruptionEvent[], density: AisDensityZone[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setAisData(disruptions, density);
    } else {
      this.svgMap?.setAisData(disruptions, density);
    }
  }

  public setCableActivity(advisories: CableAdvisory[], repairShips: RepairShip[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setCableActivity(advisories, repairShips);
    } else {
      this.svgMap?.setCableActivity(advisories, repairShips);
    }
  }

  public setCableHealth(healthMap: Record<string, CableHealthRecord>): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setCableHealth(healthMap);
    } else {
      this.svgMap?.setCableHealth(healthMap);
    }
  }

  public setProtests(events: SocialUnrestEvent[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setProtests(events);
    } else {
      this.svgMap?.setProtests(events);
    }
  }

  public setFlightDelays(delays: AirportDelayAlert[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setFlightDelays(delays);
    } else {
      this.svgMap?.setFlightDelays(delays);
    }
  }

  public setNotams(notams: FaaNotam[]): void {
    console.log(`[MapContainer] setNotams called with ${notams.length} items (useDeckGL: ${this.useDeckGL})`);
    if (this.useDeckGL) {
      this.deckGLMap?.setNotams(notams);
    } else {
      this.svgMap?.setNotams(notams);
    }
  }

  public setMilitaryFlights(flights: MilitaryFlight[], clusters: MilitaryFlightCluster[] = []): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setMilitaryFlights(flights, clusters);
    } else {
      this.svgMap?.setMilitaryFlights(flights, clusters);
    }
  }

  public setMilitaryVessels(vessels: MilitaryVessel[], clusters: MilitaryVesselCluster[] = []): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setMilitaryVessels(vessels, clusters);
    } else {
      this.svgMap?.setMilitaryVessels(vessels, clusters);
    }
  }

  public setNaturalEvents(events: NaturalEvent[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setNaturalEvents(events);
    } else {
      this.svgMap?.setNaturalEvents(events);
    }
  }

  public setFires(fires: Array<{ lat: number; lon: number; brightness: number; frp: number; confidence: number; region: string; acq_date: string; daynight: string; detectedAt?: number }>): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setFires(fires);
    } else {
      this.svgMap?.setFires(fires);
    }
  }

  public setRadiation(stations: RadiationStation[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setRadiation(stations);
    } else {
      this.svgMap?.setRadiation(stations);
    }
  }

  public setOutbreaks(outbreaks: DiseaseOutbreak[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setOutbreaks(outbreaks);
    } else {
      this.svgMap?.setOutbreaks(outbreaks);
    }
  }

  public setTechEvents(events: TechEventMarker[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setTechEvents(events);
    } else {
      this.svgMap?.setTechEvents(events);
    }
  }

  public setUcdpEvents(events: UcdpGeoEvent[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setUcdpEvents(events);
    }
  }

  public setHumanConflictEvents(events: HumanConflictEvent[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setHumanConflictEvents(events);
    } else {
      this.svgMap?.setHumanConflictEvents(events);
    }
  }

  public setDisplacementFlows(flows: DisplacementFlow[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setDisplacementFlows(flows);
    }
  }

  public setClimateAnomalies(anomalies: ClimateAnomaly[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setClimateAnomalies(anomalies);
    } else {
      this.svgMap?.setClimateAnomalies(anomalies);
    }
  }

  public showClimateAnomaly(anomaly: ClimateAnomaly): void {
    if (this.useDeckGL) {
      this.deckGLMap?.showClimateAnomaly(anomaly);
    } else {
      this.svgMap?.showClimateAnomaly(anomaly);
    }
  }

  public setCyberThreats(threats: CyberThreat[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setCyberThreats(threats);
    } else {
      this.svgMap?.setCyberThreats(threats);
    }
  }

  public setBgpAnomalies(anomalies: import('@/types').BgpAnomaly[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setBgpAnomalies(anomalies);
    } else {
      this.svgMap?.setBgpAnomalies(anomalies);
    }
  }

  public setNewsLocations(data: Array<{ lat: number; lon: number; title: string; threatLevel: string; timestamp?: Date; items?: import('@/types').NewsItem[] }>): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setNewsLocations(data);
    } else {
      this.svgMap?.setNewsLocations(data);
    }
  }

  public setPositiveEvents(events: PositiveGeoEvent[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setPositiveEvents(events);
    }
    // SVG map does not support positive events layer
  }

  public setKindnessData(points: KindnessPoint[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setKindnessData(points);
    }
    // SVG map does not support kindness layer
  }

  public setHappinessScores(data: HappinessData): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setHappinessScores(data);
    }
    // SVG map does not support choropleth overlay
  }

  public setSpeciesRecoveryZones(species: SpeciesRecovery[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setSpeciesRecoveryZones(species);
    }
    // SVG map does not support species recovery layer
  }

  public setRenewableInstallations(installations: RenewableInstallation[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setRenewableInstallations(installations);
    }
    // SVG map does not support renewable installations layer
  }

  public updateHotspotActivity(news: NewsItem[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.updateHotspotActivity(news);
    } else {
      this.svgMap?.updateHotspotActivity(news);
    }
  }

  public updateMilitaryForEscalation(flights: MilitaryFlight[], vessels: MilitaryVessel[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.updateMilitaryForEscalation(flights, vessels);
    } else {
      this.svgMap?.updateMilitaryForEscalation(flights, vessels);
    }
  }

  public getHotspotDynamicScore(hotspotId: string) {
    if (this.useDeckGL) {
      return this.deckGLMap?.getHotspotDynamicScore(hotspotId);
    }
    return this.svgMap?.getHotspotDynamicScore(hotspotId);
  }

  public highlightAssets(assets: RelatedAsset[] | null): void {
    if (this.useDeckGL) {
      this.deckGLMap?.highlightAssets(assets);
    } else {
      this.svgMap?.highlightAssets(assets);
    }
  }

  // Callback setters - MapComponent uses different names
  public onHotspotClicked(callback: (hotspot: Hotspot) => void): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setOnHotspotClick(callback);
    } else {
      this.svgMap?.onHotspotClicked(callback);
    }
  }

  public onTimeRangeChanged(callback: (range: TimeRange) => void): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setOnTimeRangeChange(callback);
    } else {
      this.svgMap?.onTimeRangeChanged(callback);
    }
  }

  public setOnLayerChange(callback: (layer: keyof MapLayers, enabled: boolean, source: 'user' | 'programmatic') => void): void {
    this.onLayerChangeCallback = callback;
    const wrappedCallback = (layer: keyof MapLayers, enabled: boolean, source: 'user' | 'programmatic') => {
      callback(layer, enabled, source);
      this.mobileLayerPicker?.setLayers(this.getState().layers);
    };
    if (this.useDeckGL) {
      this.deckGLMap?.setOnLayerChange(wrappedCallback);
    } else {
      this.svgMap?.setOnLayerChange(wrappedCallback);
    }
  }

  public onStateChanged(callback: (state: MapContainerState) => void): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setOnStateChange((state) => {
        callback({ ...state, view: state.view as MapView });
      });
    } else {
      this.svgMap?.onStateChanged(callback);
    }
  }

  public getHotspotLevels(): Record<string, string> {
    if (this.useDeckGL) {
      return this.deckGLMap?.getHotspotLevels() ?? {};
    }
    return this.svgMap?.getHotspotLevels() ?? {};
  }

  public setHotspotLevels(levels: Record<string, string>): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setHotspotLevels(levels);
    } else {
      this.svgMap?.setHotspotLevels(levels);
    }
  }

  public setReplayState(state: MapReplayState | null): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setReplayState(state);
    }
  }

  public hydrateMilitaryReplaySnapshots(frames: MilitaryReplayFrame[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.hydrateMilitaryReplaySnapshots(frames);
    }
  }

  public hydrateShipTrafficReplaySnapshots(frames: ShipTrafficReplayFrame[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.hydrateShipTrafficReplaySnapshots(frames);
    }
  }

  public getAisDataSnapshot(): { disruptions: AisDisruptionEvent[]; density: AisDensityZone[] } {
    if (this.useDeckGL) {
      return this.deckGLMap?.getAisDataSnapshot() ?? { disruptions: [], density: [] };
    }
    return { disruptions: [], density: [] };
  }

  public setOnExitReplay(cb: (() => void) | null): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setOnExitReplay(cb);
    }
  }

  public getReplayTimelineSummary(windowMs: number, cursorMs?: number): ReplayTimelineSummary | null {
    if (this.useDeckGL) {
      return this.deckGLMap?.getReplayTimelineSummary(windowMs, cursorMs) ?? null;
    }
    return null;
  }

  public getFireDataSnapshot(): { total: number; byRegion: Record<string, number> } {
    if (this.useDeckGL) {
      return this.deckGLMap?.getFireDataSnapshot() ?? { total: 0, byRegion: {} };
    }
    return { total: 0, byRegion: {} };
  }

  public initEscalationGetters(): void {
    if (this.useDeckGL) {
      this.deckGLMap?.initEscalationGetters();
    } else {
      this.svgMap?.initEscalationGetters();
    }
  }

  // UI visibility methods
  public hideLayerToggle(layer: keyof MapLayers): void {
    if (this.useDeckGL) {
      this.deckGLMap?.hideLayerToggle(layer);
    } else {
      this.svgMap?.hideLayerToggle(layer);
    }
  }

  public setLayerLoading(layer: keyof MapLayers, loading: boolean): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setLayerLoading(layer, loading);
    } else {
      this.svgMap?.setLayerLoading(layer, loading);
    }
    this.mobileLayerPicker?.setLayerLoading(layer, loading);
  }

  public setLayerReady(layer: keyof MapLayers, hasData: boolean): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setLayerReady(layer, hasData);
    } else {
      this.svgMap?.setLayerReady(layer, hasData);
    }
    this.mobileLayerPicker?.setLayerReady(layer, hasData);
  }

  public flashAssets(assetType: AssetType, ids: string[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.flashAssets(assetType, ids);
    }
    // SVG map doesn't have flashAssets - only supported in deck.gl mode
  }

  // Layer enable/disable and trigger methods
  public enableLayer(layer: keyof MapLayers): void {
    if (this.useDeckGL) {
      this.deckGLMap?.enableLayer(layer);
    } else {
      this.svgMap?.enableLayer(layer);
    }
  }

  public triggerHotspotClick(id: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.triggerHotspotClick(id);
    } else {
      this.svgMap?.triggerHotspotClick(id);
    }
  }

  public triggerConflictClick(id: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.triggerConflictClick(id);
    } else {
      this.svgMap?.triggerConflictClick(id);
    }
  }

  public triggerBaseClick(id: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.triggerBaseClick(id);
    } else {
      this.svgMap?.triggerBaseClick(id);
    }
  }

  public triggerPipelineClick(id: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.triggerPipelineClick(id);
    } else {
      this.svgMap?.triggerPipelineClick(id);
    }
  }

  public triggerCableClick(id: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.triggerCableClick(id);
    } else {
      this.svgMap?.triggerCableClick(id);
    }
  }

  public triggerDatacenterClick(id: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.triggerDatacenterClick(id);
    } else {
      this.svgMap?.triggerDatacenterClick(id);
    }
  }

  public triggerNuclearClick(id: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.triggerNuclearClick(id);
    } else {
      this.svgMap?.triggerNuclearClick(id);
    }
  }

  public triggerIrradiatorClick(id: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.triggerIrradiatorClick(id);
    } else {
      this.svgMap?.triggerIrradiatorClick(id);
    }
  }

  public flashLocation(lat: number, lon: number, durationMs?: number): void {
    if (this.useDeckGL) {
      this.deckGLMap?.flashLocation(lat, lon, durationMs);
    } else {
      this.svgMap?.flashLocation(lat, lon, durationMs);
    }
  }

  // Country click + highlight (deck.gl only)
  public onCountryClicked(callback: (country: CountryClickPayload) => void): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setOnCountryClick(callback);
    }
  }

  public highlightCountry(code: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.highlightCountry(code);
    }
  }

  public clearCountryHighlight(): void {
    if (this.useDeckGL) {
      this.deckGLMap?.clearCountryHighlight();
    }
  }

  public setRenderPaused(paused: boolean): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setRenderPaused(paused);
    }
  }

  // Dynamic search & isolation helpers
  public getSearchableItems(): MapSearchableItem[] {
    if (this.useDeckGL && this.deckGLMap) {
      return this.deckGLMap.getSearchableItems();
    }
    return [];
  }

  public getLayerDefinitions(): MapLayerDefinition[] {
    if (this.useDeckGL && this.deckGLMap) {
      return this.deckGLMap.getLayerDefinitions();
    }
    return [];
  }

  public isolateSearchItem(item: MapSearchableItem): void {
    if (this.useDeckGL) {
      this.deckGLMap?.isolateSearchItem(item);
    } else if (this.svgMap) {
      this.svgMap.enableLayer(item.layerKey);
      this.svgMap.setCenter(item.lat, item.lon);
      this.svgMap.setZoom(item.zoom ?? 4);
      this.svgMap.flashLocation(item.lat, item.lon, 2500);
    }
  }

  public isolateSearchMatches(label: string, items: MapSearchableItem[]): void {
    if (this.useDeckGL) {
      this.deckGLMap?.isolateSearchMatches(label, items);
    } else if (this.svgMap && items[0]) {
      this.svgMap.setCenter(items[0].lat, items[0].lon);
      this.svgMap.setZoom(3);
      this.svgMap.flashLocation(items[0].lat, items[0].lon, 2500);
    }
  }

  public isolateLayer(layerKey: keyof MapLayers, label: string): void {
    if (this.useDeckGL) {
      this.deckGLMap?.isolateLayer(layerKey, label);
    } else {
      this.svgMap?.enableLayer(layerKey);
    }
  }

  public isolateLocation(target: MapLocationTarget): void {
    if (this.useDeckGL) {
      this.deckGLMap?.isolateLocation(target);
    } else if (this.svgMap) {
      this.svgMap.setCenter(target.lat, target.lon);
      this.svgMap.setZoom(target.zoom ?? 4);
      this.svgMap.flashLocation(target.lat, target.lon, 2500);
    }
  }

  public clearSearchIsolation(): void {
    if (this.useDeckGL) {
      this.deckGLMap?.clearSearchIsolation();
    }
  }

  public hasSearchIsolation(): boolean {
    if (this.useDeckGL && this.deckGLMap) {
      return this.deckGLMap.hasSearchIsolation();
    }
    return false;
  }

  public setOnSearchIsolationClear(cb: () => void): void {
    if (this.useDeckGL) {
      this.deckGLMap?.setOnSearchIsolationClear(cb);
    }
  }

  // Utility methods
  public isDeckGLMode(): boolean {
    return this.useDeckGL;
  }

  public isMobileMode(): boolean {
    return this.isMobile;
  }

  public destroy(): void {
    this.mobileLayerPicker?.destroy();
    this.mobileLayerPicker = null;
    if (this.useDeckGL) {
      this.deckGLMap?.destroy();
    } else {
      this.svgMap?.destroy();
    }
  }
}
