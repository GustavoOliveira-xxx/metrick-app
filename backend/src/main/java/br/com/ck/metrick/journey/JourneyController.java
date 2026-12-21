package br.com.ck.metrick.journey;

import br.com.ck.metrick.common.ClientKeys;
import br.com.ck.metrick.common.RateLimiter;
import br.com.ck.metrick.config.MetrickProperties;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** Origens e destinos não são persistidos: a consulta é processada em memória e descartada. */
@RestController
@RequestMapping("/api/v1/journeys")
public class JourneyController {
    private final JourneyService service;
    private final RateLimiter limiter;
    private final MetrickProperties props;

    public JourneyController(JourneyService service, RateLimiter limiter, MetrickProperties props) {
        this.service = service;
        this.limiter = limiter;
        this.props = props;
    }

    @PostMapping("/compare")
    public ResponseEntity<Dto.JourneyResponse> compare(@Valid @RequestBody Dto.JourneyQuery q, HttpServletRequest req) {
        int cap = props.limits().comparePerMinute();
        limiter.check(ClientKeys.of(req, "compare"), cap, cap);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(service.compare(q));
    }
}
