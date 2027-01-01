package qa.refund;

import java.nio.charset.StandardCharsets;
import java.util.Map;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.aop.support.AopUtils;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.builder.SpringApplicationBuilder;

// Separate process, fresh context and fixtures for each input. No web server.
public class TestReplay {
    public static void main(String[] ignored) throws Exception {
        var mapper = new ObjectMapper();
        var item = mapper.readTree(new String(System.in.readAllBytes(), StandardCharsets.UTF_8));
        var args = item.path("args");
        if (!"qa.refund.RefundService".equals(item.path("owner").asText())
            || !"refund".equals(item.path("method").asText())
            || !"(Ljava/lang/String;I)Ljava/lang/String;".equals(item.path("descriptor").asText())
            || args.size() != 2 || !args.path(0).isTextual() || !args.path(1).isInt()) {
            throw new IllegalArgumentException("Expected RefundService.refund(String, int)");
        }
        try (var context = new SpringApplicationBuilder(RefundConfig.class)
                .web(WebApplicationType.NONE).run("--spring.main.banner-mode=off")) {
            var service = context.getBean(RefundService.class);
            var config = context.getBean(RefundConfig.class);
            if (!AopUtils.isCglibProxy(service)) throw new IllegalStateException("No transaction proxy");
            String result;
            boolean thrown = false;
            try {
                result = service.refund(args.get(0).textValue(), args.get(1).intValue());
            } catch (RefundConfig.FixtureException failure) {
                result = failure.getMessage();
                thrown = true;
            }
            if (config.cacheMisses.get() != 1) throw new IllegalStateException("Expected cold order cache");
            if (config.commits.get() != (thrown ? 0 : 1) || config.rollbacks.get() != (thrown ? 1 : 0)) {
                throw new IllegalStateException("Unexpected transaction outcome");
            }
            var response = Map.of("value", result, "thrown", thrown, "calls", config.calls);
            System.out.println("WEAVE_RESULT " + mapper.writeValueAsString(response));
        }
    }
}
