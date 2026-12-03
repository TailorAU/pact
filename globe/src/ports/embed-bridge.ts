export type EmbedInboundMessage =
  | {
      readonly type: "flyTo";
      readonly lon: number;
      readonly lat: number;
      readonly zoom: number;
      readonly pitch?: number;
      readonly bearing?: number;
    }
  | {
      readonly type: "selectEntity";
      readonly entityId: string;
    }
  | {
      readonly type: "setLayers";
      readonly layers: readonly string[];
    };

export type EmbedOutboundMessage =
  | {
      readonly type: "ready";
      readonly version: string;
    }
  | {
      readonly type: "entitySelected";
      readonly entityId: string;
    };

export interface EmbedOriginPolicy {
  readonly allowedParentOrigins: readonly string[];
}

export interface EmbedMessageEventLike {
  readonly origin: string;
  readonly source: unknown;
  readonly data: unknown;
}
