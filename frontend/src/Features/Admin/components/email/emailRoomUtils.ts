import {
  normalizeRoomAvailability,
  type ReservationRoomName,
} from '@/src/Endpoints/settingsApi';

export const resolveRoomAvailability = (
  override: Record<string, boolean> | null,
  cachedRoomAvailability?: Record<string, boolean> | null,
): Record<string, boolean> =>
  normalizeRoomAvailability(override ?? cachedRoomAvailability);

export const computeNextRoomAvailability = (
  current: Record<string, boolean>,
  selectedRoom: ReservationRoomName,
): { nextAvailable: boolean; updatedMap: Record<string, boolean> } => {
  const currentAvailable = current[selectedRoom] ?? true;
  const nextAvailable = !currentAvailable;
  return {
    nextAvailable,
    updatedMap: {
      ...current,
      [selectedRoom]: nextAvailable,
    },
  };
};
