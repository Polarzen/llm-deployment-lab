import { GiB, type HardwareProfile } from "../src/domain.ts";

export const legionName = "Legion R9000P 2023";

/** Simulation reference hardware supplied in the Phase 0 specification. */
export const legion: HardwareProfile = {
  cpu: "AMD Ryzen 9 7945HX",
  gpu: "NVIDIA GeForce RTX 4060 Laptop GPU",
  vram: 8 * GiB,
  ram: 16 * GiB,
  storage: null,
  os: "Windows 11",
};
