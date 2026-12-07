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

interface MapLibreStyleLayerSummary {
  readonly id: string;
}

interface MapLibreStyleSummary {
  readonly layers?: readonly MapLibreStyleLayerSummary[];
}

interface MapLibreCustomLayerInterface {
  readonly id: string;
  readonly type: "custom";
  readonly renderingMode?: "2d" | "3d";
  onAdd?(map: MapLibreMapInstance, gl: WebGLRenderingContext | WebGL2RenderingContext): void;
  render(gl: WebGLRenderingContext | WebGL2RenderingContext, options: unknown): void;
  onRemove?(map: MapLibreMapInstance, gl: WebGLRenderingContext | WebGL2RenderingContext): void;
}

interface MapLibreAttributionControlOptions {
  readonly compact?: boolean;
  readonly customAttribution?: string | readonly string[];
}

interface MapLibreMapInstance {
  on(event: string, listener: (ev?: MapLibreMapEvent) => void): void;
  on(event: string, layerId: string, listener: (ev: MapLibreMapEvent) => void): void;
  once(event: string, listener: (ev?: MapLibreMapEvent) => void): void;
  setProjection(spec: { readonly type: "globe" | "mercator" }): void;
  setStyle(style: string | Record<string, unknown>, options?: { readonly diff?: boolean }): void;
  getStyle(): MapLibreStyleSummary | undefined;
  addSource(id: string, spec: Record<string, unknown>): void;
  getSource(id: string): MapLibreGeoJsonSource | undefined;
  removeSource(id: string): void;
  addLayer(spec: Record<string, unknown> | MapLibreCustomLayerInterface, beforeId?: string): void;
  getLayer(id: string): unknown;
  removeLayer(id: string): void;
  moveLayer(id: string, beforeId?: string): void;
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
  project(lngLat: readonly [number, number]): { readonly x: number; readonly y: number };
  getCanvas(): HTMLCanvasElement;
  triggerRepaint(): void;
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
    readonly attributionControl?: boolean | MapLibreAttributionControlOptions;
  }) => MapLibreMapInstance;
}

interface Window {
  readonly maplibregl?: MapLibreGlobalNamespace;
}
