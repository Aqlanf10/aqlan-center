/** Test-only browser composition. No authentication provider or server is replaced
 * in the application build. Fake sessions/responses live only in this fixture. */
import {useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import FinanceLayout from '../../../app/finance/layout';
import CommissionsPage from '../../../app/finance/commissions/page';
import {SessionProvider,useSessionActions,type SessionInfo} from '../../../components/SessionProvider';
import {SettingsProvider} from '../../../components/SettingsProvider';

declare global {interface Window {financeSession:SessionInfo; setFinanceSession:(s:SessionInfo)=>void}}
function Fixture(){
 const {setSession}=useSessionActions();
 useEffect(()=>{window.setFinanceSession=(next)=>{window.financeSession=next;setSession(next);};},[setSession]);
 return <FinanceLayout>{location.pathname==='/finance/commissions'?<CommissionsPage/>:null}</FinanceLayout>;
}
createRoot(document.getElementById('root')!).render(
 <SessionProvider value={window.financeSession}>
  <SettingsProvider value={{'clinic.name':'SYN finance'}} serverToday="2026-12-13"><Fixture/></SettingsProvider>
 </SessionProvider>);
