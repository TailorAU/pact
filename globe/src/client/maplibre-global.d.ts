interface MapLibreLngLat {
  readonly lng: number;
  readonly lat: number;
}

interface MapLibreGeoJsonSource {
  setData(data: unknown): void;
}

interface MapLibreMapEvent {
  readonly features?: readonly {
    readonly properties?: Record<string, unknown> | null;
    readonly geometry?: { readonly type: string; readonly coordinates: unknown };
  }[];
  readonly lngLat?: MapLibreLngLat;
}

interface MapLibreMapInstance {
  on(event: string, listener: (ev?: MapLibreMapEvent) => void): void;
  on(event: string, layerId: string, listener: (ev: MapLibreMapEvent) => void): void;
  setProjection(spec: { readonly type: "globe" | "mercator" }): void;
  setStyle(style: string | Record<string, unknown>): void;
  addSource(id: string, spec: Record<string, unknown>): void;
  getSource(id: string): MapLibreGeoJsonSource | undefined;
  removeSource(id: string): void;
  addLayer(spec: Record<string, unknown>, beforeId?: string): void;
  getLayer(id: string): unknown;
  removeLayer(id: string): void;
  setLayoutProperty(layerId: string, name: string, value: unknown): void;
  flyTo(options: {
    readonly center?: readonly [number, number];
    readonly zoom?: number;
    readonly pitch?: number;
    readonly bearing?: number;
    readonly duration?: number;
  }): void;
  getZoom(): number;
  getCenter(): MapLibreLngLat;
  getCanvas(): HTMLCanvasElement;
  resize(): void;
  remove(): void;
}

interface MapLibreGlobalNamespace {
  setWorkerUrl(url: string): void;
  Map: new (options: {
    readonly container: HTMLElement | string;
    readonly style: string | Record<string, unknown>;
    readonly center?: readonly [number, number];
    readonly zoom?: number;
    readonly pitch?: number;
    readonly bearing?: number;
    readonly attributionControl?: boolean;
  }) => MapLibreMapInstance;
}

interface Window {
  readonly maplibregl?: MapLibreGlobalNamespace;
}
