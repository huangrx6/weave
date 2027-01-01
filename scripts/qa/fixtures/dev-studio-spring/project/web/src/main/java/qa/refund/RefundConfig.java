package qa.refund;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

// Real Spring transaction advice around the actual service. All I/O is replaced
// with in-memory test doubles, including the transaction resource itself.
@Configuration(proxyBeanMethods = false)
@EnableTransactionManagement(proxyTargetClass = true)
@Import(RefundService.class)
public class RefundConfig {
    final List<String> calls = new CopyOnWriteArrayList<>();
    final AtomicInteger reads = new AtomicInteger();
    final AtomicInteger payments = new AtomicInteger();
    final AtomicInteger commits = new AtomicInteger();
    final AtomicInteger rollbacks = new AtomicInteger();
    final AtomicInteger cacheMisses = new AtomicInteger();
    // A process-wide cache would leak across replays that only reset the Spring context.
    private static final Map<String,Integer> cache = new ConcurrentHashMap<>();

    static class FixtureException extends RuntimeException {
        FixtureException(String reason) { super(reason); }
    }

    @Bean
    PlatformTransactionManager transactionManager() {
        return new AbstractPlatformTransactionManager() {
            protected Object doGetTransaction() { return new Object(); }
            protected void doBegin(Object resource, TransactionDefinition def) {}
            protected void doCommit(DefaultTransactionStatus tx) { commits.incrementAndGet(); }
            protected void doRollback(DefaultTransactionStatus tx) { rollbacks.incrementAndGet(); }
        };
    }

    @Bean
    Orders orders() {
        Map<String,Integer> balances = Map.of("ORD-1024", 80, "ORD-1025", 120);
        return id -> {
            if (!TransactionSynchronizationManager.isActualTransactionActive()) {
                throw new IllegalStateException("Expected Spring transaction");
            }
            reads.incrementAndGet();
            calls.add("orders.available(" + id + ")");
            return cache.computeIfAbsent(id, key -> {
                cacheMisses.incrementAndGet();
                if (!balances.containsKey(key)) throw new FixtureException("Missing order fixture");
                return balances.get(key);
            });
        };
    }

    @Bean
    PaymentGateway pay() {
        return (id, amount) -> {
            payments.incrementAndGet();
            calls.add("pay.refund(" + id + "," + amount + ")");
            if (id.equals("ORD-1024") && amount == 78) throw new FixtureException("Simulated gateway timeout");
            if (id.equals("ORD-1024") && amount == 80 || id.equals("ORD-1025") && amount == 81) return "APPROVED";
            throw new FixtureException("Missing payment fixture");
        };
    }
}
