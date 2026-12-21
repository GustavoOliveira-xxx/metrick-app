export interface Place { lat: number; lon: number; label?: string }
export type PriceStatus = 'OFFICIAL' | 'CALCULATED' | 'OBSERVED' | 'ESTIMATED' | 'MIXED' | 'INCOMPLETE' | 'UNAVAILABLE';
export interface CostItem { component: string; legSequence: number | null; amount: number | null; amountLow: number | null; amountHigh: number | null; currency: string;
  unit: string; source: string | null; parameters: Record<string, any>; validAt: string | null; status: string; label: string }
export interface CostBreakdown { currency: 'BRL'; status: PriceStatus; total: number | null; subtotalKnown: number | null; intervalLow: number | null; intervalHigh: number | null;
  items: CostItem[]; unknownItems: string[]; feesIncluded: Record<string, boolean>; methodVersion: string | null; assumptions: string[]; warnings: string[];
  perUnit: 'PERSON' | 'VEHICLE'; economicCost: number | null }
export interface Leg { sequence: number; mode: string; from: number[]; to: number[]; fromName: string; toName: string; distanceMeters: number; durationSeconds: number;
  departure: string; arrival: string; route: Record<string, any> | null; stopIds: string[] | null; waitSeconds: number | null; estimatedCost: number | null;
  geometry: number[][]; source: string; status: string; notes: string[] }
export interface Alternative { id: string; title: string; modes: string[]; orderedLegs: Leg[]; distanceMeters: number; durationSeconds: number; waitSeconds: number | null;
  walkingDistanceMeters: number; transfers: number; departure: string; arrival: string; cost: CostBreakdown; coverage: { level: string; description: string };
  routingProvider: string; warnings: string[]; routeDataVersion: string; emissionsKgCo2: number | null; extras: Record<string, any> }
export interface ModeStatus { mode: string; status: 'OK' | 'UNAVAILABLE' | 'NO_PRICE'; message: string | null }
export interface Notice { id: number; title: string; body: string; severity: 'INFO' | 'WARNING' | 'CRITICAL'; reason: string | null; routeExternalIds: string[]; startsAt: string;
  endsAt: string | null; regionCode: string | null }
export interface CompareResponse { requestId: string | null; regionCode: string; regionName: string; departureAt: string; alternatives: Alternative[]; modeStatus: ModeStatus[];
  warnings: string[]; sorting: { default: string; weights: Record<string, number>; normalization: string; orders: Record<string, string[]>; scores: Record<string, number>;
    cheapestDependsOnEstimates: boolean }; notices: Notice[]; privacy: string }
export interface VehiclePrefs { carKmPerLiter?: number; carFuel?: string; motoKmPerLiter?: number; motoFuel?: string; fuelPricePerLiter?: number; evKwhPerKm?: number;
  evPricePerKwh?: number; evChargingLoss?: number; economicCostPerKm?: number }
export interface CompareQuery { origin: Place; destination: Place; departureAt?: string; modes?: string[]; vehiclePreferences?: VehiclePrefs; paymentCondition?: string;
  parkingCost?: number; tollCost?: number; passengers?: number; includeEconomicCost?: boolean; wheelchair?: boolean;
  rideHail?: { quoteAmount?: number; quoteObservedAt?: string; simBase?: number; simPerKm?: number; simPerMin?: number; simMinimum?: number } }
export interface Region { code: string; name: string; municipalityCode: string; isPilot: boolean; boundary: any; routingExtent: number[] | null; centroid: number[] | null;
  coverageNotes: string | null; enabledModes: string[] | null }
