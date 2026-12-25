import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import {
  NoDrivingRouteError,
  RoutingUnavailableError,
  type DrivingRoute,
  type RoadPoint,
  type RoadRouter,
  type RouteStart,
  type RouteTurn,
} from '@auth/installation/domain/ports/road-router.port';

const TIMEOUT_MS = 8_000;

type Maneuver = {
  type: number;
  instruction: string;
  verbal_transition_alert_instruction?: string;
  verbal_pre_transition_instruction?: string;
  street_names?: string[];
  /** Kilometres. */
  length: number;
  time: number;
  begin_shape_index: number;
  roundabout_exit_count?: number;
};

type RouteAnswer = {
  trip?: { legs?: Array<{ shape?: string; maneuvers?: Maneuver[] }>; summary?: { length?: number; time?: number } };
  error_code?: number;
};

const place = (point: RoadPoint) => ({ lat: point.latitude, lon: point.longitude });

const toTurn = (step: Maneuver): RouteTurn => ({
  type: step.type,
  text: step.instruction,
  spokenAhead: step.verbal_transition_alert_instruction ?? null,
  spoken: step.verbal_pre_transition_instruction ?? null,
  street: step.street_names?.[0] ?? null,
  distanceMeters: Math.round(step.length * 1000),
  durationSeconds: Math.round(step.time),
  shapeIndex: step.begin_shape_index,
  roundaboutExit: step.roundabout_exit_count ?? null,
});

@Injectable()
export class ValhallaRoadRouter implements RoadRouter {
  private readonly logger = new Logger(ValhallaRoadRouter.name);

  constructor(@Inject(AppConfigService) private readonly config: Pick<AppConfigService, 'valhallaUrl'>) {}

  async drive(from: RouteStart, to: RoadPoint): Promise<DrivingRoute> {
    let status: number;
    let answer: RouteAnswer;
    try {
      // POST, because the engine logs request URLs and these points say where a person is.
      const response = await fetch(`${this.config.valhallaUrl}/route`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          locations: [{ ...place(from), ...(from.heading !== undefined && { heading: Math.round(from.heading) % 360, heading_tolerance: 60 }) }, place(to)],
          costing: 'auto',
          units: 'kilometers',
          language: 'en-US',
          directions_type: 'instructions',
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      answer = (await response.json()) as RouteAnswer;
    } catch (error) {
      this.logger.warn(`road_routing_failed:${error instanceof Error ? error.name : 'unknown'}`);
      throw new RoutingUnavailableError();
    }

    const code = answer.error_code ?? 0;
    // Codes 100 to 499 are about the points: no road near one, no path between them, too far apart.
    if (status === 400 && code >= 100 && code < 500) throw new NoDrivingRouteError('No driving route to this job was found', 'no_route');

    const { shape, maneuvers } = answer.trip?.legs?.[0] ?? {};
    const { length, time } = answer.trip?.summary ?? {};
    if (status !== 200 || !shape || !maneuvers || length === undefined || time === undefined) {
      this.logger.warn(`road_routing_failed:status_${status}_code_${code}`);
      throw new RoutingUnavailableError();
    }
    return { shape, shapeEncoding: 'polyline6', distanceKm: length, durationSeconds: Math.round(time), turns: maneuvers.map(toTurn) };
  }
}
