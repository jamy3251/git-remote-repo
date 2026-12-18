#pragma once
#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "Rules/LLLamps.h"
#include "LLProps.generated.h"

class UStaticMeshComponent; class UPointLightComponent; class UHierarchicalInstancedStaticMeshComponent; class UAudioComponent;

/** 등 하나. 켜면 둘레에 풀과 꽃이 올라오고 벌레가 운다. */
UCLASS()
class LASTLIGHT_API ALLLamp : public AActor
{
	GENERATED_BODY()
public:
	ALLLamp();
	void Setup(int32 InIndex);
	void Show(ELLLamp S, bool bInstant = false);
	void Place(const FVector& At, float Yaw);      // 길이 휘면 아직 안 세운 자리도 옮겨진다
	void SetShadow(bool b);
	virtual void Tick(float Dt) override;
	int32 Index = 0;
	bool IsUp() const { return Rise >= 1; }
private:
	UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Post;
	UPROPERTY() TObjectPtr<UStaticMeshComponent> Stones;
	UPROPERTY() TObjectPtr<UStaticMeshComponent> Bulb;
	UPROPERTY() TObjectPtr<USceneComponent> Pole;
	UPROPERTY() TObjectPtr<UPointLightComponent> Light;
	UPROPERTY() TObjectPtr<UHierarchicalInstancedStaticMeshComponent> Grass;
	UPROPERTY() TObjectPtr<UHierarchicalInstancedStaticMeshComponent> Bloom;
	UPROPERTY() TObjectPtr<UAudioComponent> Bugs;
	ELLLamp State = ELLLamp::Hole;
	float Rise = 0, Glow = 0, Grow = 0, Time = 0;
	int32 Knocks = 0;
};

/** 기둥을 나르는 수레. 끌면 뒤를 따라온다. */
UCLASS()
class LASTLIGHT_API ALLCart : public AActor
{
	GENERATED_BODY()
public:
	ALLCart();
	void Setup();
	void ShowPosts(int32 N);
	virtual void Tick(float Dt) override;
	TWeakObjectPtr<AActor> Puller;
private:
	UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Posts;
	UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Wheels;
	UPROPERTY() TObjectPtr<UAudioComponent> Creak;
	float Roll = 0;
};

/**
 * 서리 수레거미. 등에 명부에서 지워진 수레의 바퀴 여덟 개가 박혀 돈다. 바퀴마다 집안 표시와 방울이 있다.
 * 움직임만 맡는다. 언제 덤비고 언제 굳는지는 게임이 정한다.
 */
UCLASS()
class LASTLIGHT_API ALLSpider : public AActor
{
	GENERATED_BODY()
public:
	ALLSpider();
	void Setup();
	virtual void Tick(float Dt) override;
	void Circle(const FVector& Center, float Radius) { Home = Center; Ring = Radius; Mode = EMode::Circle; }
	void Charge(AActor* At) { Target = At; Mode = EMode::Charge; ChargeLeft = 1.4f; }
	/** 바퀴가 멈춘 직후에는 등을 돌려 불빛을 피한다. 그때는 굳지 않는다. */
	bool Freeze(float For) { if (Shy > 0 || Mode == EMode::Down || Mode == EMode::Away) return false; Frozen = For; Mode = EMode::Circle; return true; }
	bool IsShy() const { return Shy > 0; }
	void Listen(float For) { Frozen = For; Shy = 0; if (Mode == EMode::Charge) Mode = EMode::Circle; }   // 방울 소리 쪽으로 몸을 돌리고 멈춘다
	void Buck(const FVector& From);          // 바퀴가 멈추면 몸을 털며 물러난다
	void StopWheel(int32 I);
	void Bind();                             // 다리를 접고 주저앉는다
	void Run(const FVector& Away);           // 달아난다
	bool IsFrozen() const { return Frozen > 0; }
	bool IsCharging() const { return Mode == EMode::Charge; }
	bool IsDown() const { return Mode == EMode::Down; }
	float Speed = 380;
private:
	enum class EMode : uint8 { Circle, Charge, Down, Away };
	void Pose(float Dt);
	UPROPERTY() TObjectPtr<USceneComponent> Body;
	UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Legs;      // 다리 하나에 두 마디
	UPROPERTY() TArray<TObjectPtr<USceneComponent>> Wheels;
	UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Hooks;
	UPROPERTY() TObjectPtr<UAudioComponent> Creak;
	TWeakObjectPtr<AActor> Target;
	TArray<bool> Stuck;
	EMode Mode = EMode::Circle;
	FVector Home = FVector::ZeroVector, Flee = FVector::ZeroVector;
	float Ring = 700, Angle = 0, Gait = 0, Frozen = 0, ChargeLeft = 0, Low = 0, Roll = 0, Moved = 0, BellLeft = 0, BuckLeft = 0, Shy = 0;
	FVector BuckDir = FVector::ZeroVector;
};
