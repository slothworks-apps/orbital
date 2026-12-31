import { create } from 'zustand'

/** Where the open field ends, from the top of the window; 0 while it is closed. The map's notices stand under it. */
export const useHoustonSpace = create<{ bottomPx: number }>(() => ({ bottomPx: 0 }))
