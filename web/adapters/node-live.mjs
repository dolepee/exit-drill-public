import { handleCheck } from '../../src/api/check.mjs';
export function checkExit({ mint, size, lossBps, stressBps }) {
 return handleCheck('/api/check?'+new URLSearchParams({mint,size,lossBps,...(stressBps==null?{}:{stressBps})}));
}
