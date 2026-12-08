import React from 'react';
import ReactDOM from 'react-dom/client';
import { startOverlayAutoUpdate } from './lib/autoUpdate';
import { DancefloorOverlayPage } from './pages/DancefloorOverlayPage';
import './dancefloor.css';
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><DancefloorOverlayPage/></React.StrictMode>);

startOverlayAutoUpdate();
