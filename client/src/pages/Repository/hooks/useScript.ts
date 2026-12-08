// Injects an external script (e.g. Voyager) exactly once. Voyager's bundle registers global
// custom elements that cannot be redefined, so re-injecting the same src re-executes it and
// throws; this guards against duplicate injection and intentionally leaves it loaded (removing
// the <script> does not un-register the custom elements, so re-adding later would re-execute).

import { useEffect } from 'react';

function useScript(url: string): void {
    useEffect(() => {
        if (document.querySelector(`script[src="${url}"]`))
            return;
        const script = document.createElement('script');
        script.src = url;
        script.async = true;
        document.body.appendChild(script);
    }, [url]);
}

export default useScript;