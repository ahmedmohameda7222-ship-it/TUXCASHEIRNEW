import { createContext } from 'react';

/** The single app-shell slot for a desktop record inspector. */
export const AdminDockContext = createContext<HTMLDivElement | null>(null);
