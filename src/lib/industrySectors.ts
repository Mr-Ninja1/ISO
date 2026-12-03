export const INDUSTRY_SECTORS = [
  {
    code: "mining_quarrying",
    name: "Mining & Quarrying",
    description: "Contractors & operators",
    coreStandards: ["ISO 45001", "ISO 14001"],
  },
  {
    code: "manufacturing_food_processing",
    name: "Manufacturing & Food Processing",
    description: "Manufacturers, processors & packers",
    coreStandards: ["ISO 9001", "ISO 22000"],
  },
  {
    code: "construction_engineering",
    name: "Construction & Engineering",
    description: "Construction, civil & engineering services",
    coreStandards: ["ISO 45001", "ISO 9001"],
  },
  {
    code: "other",
    name: "Other / Not listed",
    description: "Tell us the sector your organisation works in",
    coreStandards: [],
  },
] as const;

export type IndustrySectorCode = (typeof INDUSTRY_SECTORS)[number]["code"];

export function isIndustrySectorCode(value: string): value is IndustrySectorCode {
  return INDUSTRY_SECTORS.some((sector) => sector.code === value);
}

export function getIndustrySector(code: string) {
  return INDUSTRY_SECTORS.find((sector) => sector.code === code) ?? null;
}
