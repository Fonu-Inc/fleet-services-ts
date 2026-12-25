export type RoadPoint = { latitude: number; longitude: number };

export type RouteStart = RoadPoint & {
  /** Degrees clockwise from north. Keeps a re-route from beginning with a U-turn. */
  heading?: number;
};

export type RouteTurn = {
  /** Valhalla's maneuver number. */
  type: number;
  text: string;
  spokenAhead: string | null;
  spoken: string | null;
  street: string | null;
  distanceMeters: number;
  durationSeconds: number;
  /** Index of the point in the decoded shape where the turn begins. */
  shapeIndex: number;
  roundaboutExit: number | null;
};

export type DrivingRoute = {
  /** Encoded polyline, precision 6. */
  shape: string;
  shapeEncoding: 'polyline6';
  distanceKm: number;
  durationSeconds: number;
  turns: RouteTurn[];
};

export interface RoadRouter {
  /** Throws NoDrivingRouteError or RoutingUnavailableError. */
  drive(from: RouteStart, to: RoadPoint): Promise<DrivingRoute>;
}

export const ROAD_ROUTER = Symbol('ROAD_ROUTER');

export class NoDrivingRouteError extends Error {
  constructor(message: string, readonly code: 'job_position_missing' | 'no_route') {
    super(message);
    this.name = 'NoDrivingRouteError';
  }
}

export class RoutingUnavailableError extends Error {
  constructor() {
    super('Routes are unavailable right now. Try again shortly');
    this.name = 'RoutingUnavailableError';
  }
}

export class RouteLimitError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super(`Too many route requests, try again in ${retryAfterSeconds} seconds`);
    this.name = 'RouteLimitError';
  }
}
