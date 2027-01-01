package qa.refund;

import java.util.Map;
import org.springframework.aop.support.AopUtils;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;
import org.springframework.context.annotation.Import;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@SpringBootConfiguration
@EnableAutoConfiguration
@Import({RefundConfig.class, RefundController.class})
public class RefundApplication {
    public static void main(String[] args) {
        var context = (ServletWebServerApplicationContext) SpringApplication.run(RefundApplication.class,
            "--server.address=127.0.0.1", "--server.port=0", "--spring.main.banner-mode=off");
        System.out.println("WEAVE_READY " + context.getWebServer().getPort());
    }
}

@RestController
class RefundController {
    private final RefundService service;
    private final RefundConfig config;

    RefundController(RefundService service, RefundConfig config) {
        this.service = service;
        this.config = config;
    }

    @PostMapping("/refund")
    public String refund(@RequestParam String orderId, @RequestParam int amount) {
        return service.refund(orderId, amount);
    }

    @PostMapping("/refund-long")
    public String review(@RequestParam String orderId, @RequestParam long amount) {
        return service.refund(orderId, amount);
    }

    @GetMapping("/stats")
    public Map<String,Object> stats() {
        return Map.of("payments", config.payments.get(), "reads", config.reads.get(),
            "commits", config.commits.get(), "proxy", AopUtils.isCglibProxy(service),
            "boot", SpringBootVersion.getVersion(), "calls", config.calls,
            "cacheMisses", config.cacheMisses.get(), "rollbacks", config.rollbacks.get());
    }
}
