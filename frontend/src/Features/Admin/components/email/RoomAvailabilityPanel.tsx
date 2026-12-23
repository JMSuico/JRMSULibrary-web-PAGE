import React from 'react';
import { ScrollableSelect } from '@/src/Components/Shared/ScrollableSelect';
import {
  RESERVATION_ROOMS,
  type ReservationRoomName,
} from '@/src/Endpoints/settingsApi';

export interface RoomAvailabilityPanelProps {
  selectedRoom: ReservationRoomName;
  onSelectRoom: (room: ReservationRoomName) => void;
  roomAvailability: Record<string, boolean>;
  isUpdating: boolean;
  onToggle: () => void;
}

export const RoomAvailabilityPanel: React.FC<RoomAvailabilityPanelProps> = ({
  selectedRoom,
  onSelectRoom,
  roomAvailability,
  isUpdating,
  onToggle,
}) => {
  const isAvailable = roomAvailability[selectedRoom] ?? true;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-gray-500 whitespace-nowrap">
        Room/Table:
      </span>
      <ScrollableSelect
        value={selectedRoom}
        onChange={(val) => onSelectRoom(val as ReservationRoomName)}
        options={RESERVATION_ROOMS.map((room) => ({ value: room, label: room }))}
        ariaLabel="Room or table availability"
        menuMaxHeightClass="max-h-52"
        className="min-w-[210px]"
      />
      <button
        type="button"
        onClick={onToggle}
        disabled={isUpdating}
        aria-pressed={isAvailable}
        title={`Toggle ${selectedRoom} availability`}
        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait ${
          isAvailable
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
            : 'bg-slate-100 text-slate-500 border-slate-200 hover:bg-slate-200/70'
        }`}
      >
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            isAvailable ? 'bg-emerald-500' : 'bg-slate-400'
          }`}
        />
        <span className="whitespace-nowrap">
          {isAvailable ? 'Available' : 'Unavailable'}
        </span>
      </button>
    </div>
  );
};
