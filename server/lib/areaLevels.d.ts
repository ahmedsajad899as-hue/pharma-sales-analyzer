export type AreaLevel = 'center' | 'qada' | 'nahiya';
export const AREA_LEVELS: AreaLevel[];
export function areaLevel(name: string, province: string | null | undefined, adminLevel?: string | null): AreaLevel | null;
