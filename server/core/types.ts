/** Contratos públicos (seção 11.1 da especificação). Valores monetários em reais com 2 casas. */
export interface Place { lat: number; lon: number; label?: string }

export interface VehiclePreferences {
  carKmPerLiter?: number; carFuel?: string; motoKmPerLiter?: number; motoFuel?: string; fuelPricePerLiter?: number;
  evKwhPerKm?: number; evPricePerKwh?: number; evChargingLoss?: number; economicCostPerKm?: number;
}

export interface RideHailInput { quoteAmount?: number; quoteObservedAt?: string; simBase?: number; simPerKm?: number; simPerMin?: number; simMinimum?: number }

export interface JourneyQuery {
  requestId?: string; origin: Place; destination: Place; departureAt?: string; modes?: string[]; vehiclePreferences?: VehiclePreferences;
  paymentCondition?: 'CARD' | 'VALE_TRANSPORTE' | 'NO_INTEGRATION'; parkingCost?: number; tollCost?: number; passengers?: number;
  includeEconomicCost?: boolean; wheelchair?: boolean; rideHail?: RideHailInput;
}

export type PriceStatus = 'OFFICIAL' | 'CALCULATED' | 'OBSERVED' | 'ESTIMATED' | 'MIXED' | 'INCOMPLETE' | 'UNAVAILABLE';

export interface CostItem {
  component: string; legSequence: number | null; amount: number | null; amountLow: number | null; amountHigh: number | null; currency: 'BRL'; unit: string;
  source: string | null; parameters: Record<string, unknown>; validAt: string | null; applicable: boolean; status: PriceStatus | string; label: string;
}

export interface CostBreakdown {
  currency: 'BRL'; status: PriceStatus; total: number | null; subtotalKnown: number | null; intervalLow: number | null; intervalHigh: number | null;
  items: CostItem[]; unknownItems: string[]; feesIncluded: Record<string, boolean>; methodVersion: string | null; assumptions: string[]; warnings: string[];
  perUnit: 'PERSON' | 'VEHICLE'; economicCost: number | null;
}

export interface JourneyLeg {
  sequence: number; mode: string; from: number[]; to: number[]; fromName: string; toName: string; distanceMeters: number; durationSeconds: number;
  departure: string; arrival: string; route: Record<string, unknown> | null; stopIds: string[] | null; waitSeconds: number | null; estimatedCost: number | null;
  geometry: number[][]; source: string; status: string; notes: string[];
}

export interface JourneyAlternative {
  id: string; title: string; modes: string[]; orderedLegs: JourneyLeg[]; distanceMeters: number; durationSeconds: number; waitSeconds: number | null;
  walkingDistanceMeters: number; transfers: number; departure: string; arrival: string; cost: CostBreakdown; coverage: { level: string; description: string };
  routingProvider: string; warnings: string[]; routeDataVersion: string; emissionsKgCo2: number | null; extras: Record<string, unknown>;
}

export interface ModeStatus { mode: string; status: 'OK' | 'UNAVAILABLE' | 'NO_PRICE'; message: string | null }
